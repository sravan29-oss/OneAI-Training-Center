import { Router } from 'express';
import { resolve } from 'node:path';
import rateLimit from 'express-rate-limit';
import multer from 'multer';
import PDFDocument from 'pdfkit';
import { z } from 'zod';
import { actor, audit, body, courseScope, db, email, ensure, id, label, roles, route, serializable, studentCourseScope, verifyLogin } from './core.js';
import type { Prisma } from '@prisma/client';
import { isChoiceQuestionType } from '../shared/assessment.js';
import { accessibleLesson, lessonOrder, lessonSummary, moduleOrder, requireLessonRelease, studentCourses } from './course-access.js';
import { calculateScore, fileKind, scoreAssessmentSubmission, type NormalizedSubmittedAnswer } from './rules.js';
import { pathState, requireActivity, finishPath } from './studio-access.js';
import { isReadingFile, legacyContentToSections, sectionCategory, sectionsSchema } from '../shared/studio.js';
import { readStoredFile, removeFile, storeFile } from './teaching-storage.js';
import { coursePdfFilter, readingRequiredMessage, requireCourseReading, unfinishedCourseReading } from './course-reading.js';
import { confirmLessonReading, recordReadingView, requireLegacyReading } from './lesson-reading.js';
import { ensureLessonAssessmentEnqueued, ensureMissingAssessmentsForStudent, kickAssessmentWorker } from './assessment-jobs.js';
import { countDayLearningAttempts, dayLearningState, requireDayLearningFinished } from './day-learning-access.js';
import { daySourceKind } from './day-learning-sources.js';
import { dayLearningPolicySchema, dayMaterialSchema } from '../shared/day-learning.js';

export const publicApi = Router();
export const learning = Router();
const publicLesson = { id: true, day: true, title: true } as const;
const submissionFields = { id: true, answer: true, fileName: true, marks: true, feedback: true, gradedAt: true, submittedAt: true } as const;
const quizFields = {
  id: true,
  title: true,
  durationSeconds: true,
  passPercent: true,
  maxAttempts: true,
  required: true,
  totalMarks: true,
  revision: true,
  generationSource: true,
  language: true,
} as const;

function summarizeQuiz<T extends {
  revision: number;
  questions?: { difficulty: string; questionType: string; revision: number }[];
}>(item: T) {
  const activeQuestions = (item.questions ?? []).filter(q => q.revision === item.revision);
  const { questions: _stripped, ...rest } = item;
  return {
    ...rest,
    questionCount: activeQuestions.length,
    questionTypes: [...new Set(activeQuestions.map(q => q.questionType))],
    difficultyCounts: {
      FOUNDATION: activeQuestions.filter(q => q.difficulty === 'FOUNDATION').length,
      INTERMEDIATE: activeQuestions.filter(q => q.difficulty === 'INTERMEDIATE' || q.difficulty === 'APPLICATION').length,
      ADVANCED: activeQuestions.filter(q => q.difficulty === 'ADVANCED' || q.difficulty === 'SYNTHESIS').length,
    },
  };
}
const teluguFont = resolve('server/assets/NotoSansTelugu.ttf');

publicApi.get('/health', route(async (_req, res) => {
  const commit = process.env.RENDER_GIT_COMMIT;
  if (commit && /^[0-9a-f]{40}$/i.test(commit)) {
    const [migration] = await db.$queryRaw<{ applied: boolean }[]>`
      SELECT COUNT(DISTINCT migration_name) = 2 AS applied FROM "_prisma_migrations"
      WHERE migration_name IN ('20261203020000_assessment_source_evidence', '20261204000000_day_generation_workflow')
        AND finished_at IS NOT NULL AND rolled_back_at IS NULL
    `;
    ensure(migration?.applied, 503, 'The day generation workflow migration is pending.');
    res.set('X-Release-Commit', commit);
  } else {
    await db.$queryRaw`SELECT 1`;
  }
  res.json({ status: 'ok' });
}));
publicApi.get('/courses', route(async (_req, res) => {
  res.json(await db.course.findMany({
    where: { published: true, archived: false, publicVisible: true, isSystemSeed: false, createdById: { not: null } },
    orderBy: { createdAt: 'asc' },
    select: {
      id: true,
      slug: true,
      title: true,
      description: true,
      thumbnail: true,
      duration: true,
      category: true,
      level: true,
      languages: true,
      objectives: true,
      enrollmentOpen: true,
      releaseMode: true,
      published: true,
      publicVisible: true,
      status: true,
      createdAt: true,
      updatedAt: true,
      modules: { orderBy: moduleOrder, include: { lessons: { where: { visible: true }, orderBy: lessonOrder, select: publicLesson } } },
    },
  }));
}));
publicApi.post('/contact', rateLimit({ windowMs: 15 * 60_000, limit: 5, message: { error: 'Please wait before submitting another message' } }), route(async (req, res) => {
  const data = z.object({ name: label, email, body }).parse(req.body);
  await db.contactMessage.create({ data });
  res.status(201).json({ status: 'received' });
}));
publicApi.get('/certificates/:id', route(async (req, res) => {
  const certificate = await db.certificate.findFirst({ where: { id: id.parse(req.params.id), revokedAt: null }, select: { id: true, studentName: true, courseTitle: true, duration: true, issuedAt: true } });
  ensure(certificate, 404, 'Certificate unavailable or revoked');
  res.json(certificate);
}));

learning.use(verifyLogin);
learning.get('/courses', route(async (_req, res) => {
  const user = actor(res);
  if (user.roleName === 'STUDENT') {
    res.json(await studentCourses(user.id));
    return;
  }
  const courses = await db.course.findMany({
    where: courseScope(user),
    orderBy: { createdAt: 'asc' },
    include: {
      createdBy: { select: { id: true, name: true, email: true } },
      _count: { select: { enrollments: true } },
      modules: { orderBy: moduleOrder, include: { lessons: { orderBy: lessonOrder, select: { ...lessonSummary, dayLearningMaterial: true } } } },
    },
  });
  res.json(courses.map(course => ({
    ...course, modules: course.modules.map(module => ({
      ...module, lessons: module.lessons.map(({ dayLearningMaterial, ...lesson }) => ({
        ...lesson,
        dayLearning: Boolean(dayLearningMaterial),
        materialPlan: Boolean(dayMaterialSchema.safeParse(dayLearningMaterial).data?.generationKey),
      })),
    })),
  })));
}));

learning.get('/enrollment-status', roles('STUDENT'), route(async (_req, res) => {
  const studentId = actor(res).id;
  const active = { studentId, revokedAt: null };
  const visibleCourse = { archived: false, isSystemSeed: false, createdById: { not: null } };
  const [pending, locked] = await Promise.all([
    db.enrollment.count({ where: { ...active, course: { ...visibleCourse, published: false } } }),
    db.enrollment.count({ where: { ...active, course: { ...visibleCourse, published: true, NOT: studentCourseScope(studentId) } } }),
  ]);
  res.json({ pending, locked });
}));

learning.get('/available-courses', roles('STUDENT'), route(async (_req, res) => {
  const user = actor(res);
  res.json(await db.course.findMany({
    where: {
      published: true, archived: false, publicVisible: true, isSystemSeed: false,
      createdById: { not: null }, enrollments: { none: { studentId: user.id } },
    },
    orderBy: { createdAt: 'desc' },
    select: {
      id: true,
      slug: true,
      title: true,
      description: true,
      thumbnail: true,
      category: true,
      level: true,
      languages: true,
      duration: true,
      enrollmentOpen: true,
      publicVisible: true,
      published: true,
      status: true,
      modules: {
        orderBy: moduleOrder,
        select: {
          id: true,
          title: true,
          position: true,
          lessons: { where: { visible: true }, select: { id: true } },
        },
      },
    },
  }));
}));

learning.post('/courses/:id/enroll', roles('STUDENT'), route(async (req, res) => {
  const user = actor(res);
  const courseId = id.parse(req.params.id);
  const enrollment = await serializable(async tx => {
    const course = await tx.course.findFirst({ where: { id: courseId, published: true, archived: false, publicVisible: true, enrollmentOpen: true, isSystemSeed: false, createdById: { not: null } }, select: { id: true } });
    ensure(course, 404, 'This course is not currently open for enrollment.');
    await tx.enrollment.createMany({ data: { courseId, studentId: user.id }, skipDuplicates: true });
    const record = await tx.enrollment.findUnique({ where: { courseId_studentId: { studentId: user.id, courseId } } });
    ensure(record && !record.revokedAt, 403, 'Enrollment is unavailable. Contact the training center.');
    return record;
  });
  res.json(enrollment);
}));

learning.post('/courses/:id/pdfs/:resourceId/finish', roles('STUDENT'), route(async (req, res) => {
  const user = actor(res);
  const courseId = id.parse(req.params.id);
  const resourceId = id.parse(req.params.resourceId);
  const progress = await serializable(async tx => {
    const resource = await tx.courseResource.findFirst({
      where: { id: resourceId, courseId, ...coursePdfFilter, course: courseScope(user) },
      select: { id: true },
    });
    ensure(resource, 404, 'Course PDF unavailable');
    const completion = await tx.courseResourceCompletion.upsert({
      where: { resourceId_studentId: { resourceId, studentId: user.id } },
      create: { resourceId, studentId: user.id },
      update: {},
      select: { completedAt: true },
    });
    const remaining = await tx.courseResource.count({
      where: { courseId, ...coursePdfFilter, completions: { none: { studentId: user.id } } },
    });
    if (remaining > 0) return { ...completion, remaining, nextCourseId: null };
    await tx.enrollment.updateMany({
      where: { courseId, studentId: user.id, revokedAt: null, readingCompletedAt: null },
      data: { readingCompletedAt: new Date() },
    });
    const next = await tx.course.findFirst({
      where: { prerequisiteCourseId: courseId, ...courseScope(user) },
      orderBy: { createdAt: 'asc' },
      select: { id: true },
    });
    return { ...completion, remaining, nextCourseId: next?.id ?? null };
  });
  res.json(progress);
}));

learning.get('/lessons/:id', route(async (req, res) => {
  const user = actor(res);
  const lesson = await accessibleLesson(user, req.params.id);
  if (user.roleName === 'STUDENT' && lesson.dayLearningMaterial) {
    res.json({ id: lesson.id, title: lesson.title, day: lesson.day, moduleId: lesson.moduleId, dayLearning: true });
    return;
  }
  const own = { studentId: user.id };
  const [assignments, quizzes, progress, bookmark, files, workspace] = await Promise.all([
    db.assignment.findMany({ where: { lessonId: lesson.id }, include: { submissions: { where: own, select: submissionFields } } }),
    db.quiz.findMany({
      where: {
        lessonId: lesson.id,
        ...(user.roleName === 'STUDENT' ? { isPublished: true, status: 'READY', archivedAt: null } : { archivedAt: null }),
      },
      select: {
        ...quizFields,
        attempts: { where: own, orderBy: { number: 'desc' } },
        questions: { select: { difficulty: true, questionType: true, revision: true } },
      },
    }),
    db.lessonProgress.findUnique({ where: { studentId_lessonId: { ...own, lessonId: lesson.id } } }),
    db.bookmark.findUnique({ where: { studentId_lessonId: { ...own, lessonId: lesson.id } } }),
    db.teachingFile.findMany({
      where: { lessonId: lesson.id, ...(user.roleName === 'STUDENT' ? { published: true } : {}) },
      select: { id: true, name: true, title: true, description: true, language: true, downloadable: true, mime: true, bytes: true, position: true },
      orderBy: [{ position: 'asc' }, { createdAt: 'asc' }],
    }),
    user.roleName === 'STUDENT'
      ? db.learningWorkspace.findUnique({ where: { studentId_lessonId: { ...own, lessonId: lesson.id } } })
      : Promise.resolve(null),
  ]);

  const { draft: _draft, live, draftState, content, ...summary } = lesson;
  if (user.roleName !== 'STUDENT') {
    res.json({ ...summary, draftState, content, live, files, assignments, quizzes: quizzes.map(summarizeQuiz), progress, bookmark });
    return;
  }

  const state = lesson.managed ? await pathState(user.id, lesson.id) : null;
  const readingFiles = lesson.managed ? [] : files.filter(file => isReadingFile(file.mime));
  const confirmedFiles = readingFiles.length ? await db.lessonReading.count({ where: {
    ...own, lessonId: lesson.id, confirmedAt: { not: null }, resourceKey: { in: readingFiles.map(file => file.id) },
  } }) : 0;
  const safeContent = { ...((content ?? {}) as Record<string, unknown>) };
  delete safeContent.facultyNotes;

  const liveParsed = sectionsSchema.safeParse(live);
  const resolvedSections = state
    ? state.steps
    : liveParsed.success && liveParsed.data.length
      ? liveParsed.data
      : legacyContentToSections(lesson.id, safeContent, {
          hasQuizzes: quizzes.length > 0,
          hasAssignments: assignments.length > 0,
          assignmentTitle: assignments[0]?.title,
          assignmentEn: assignments[0]?.instructions ?? undefined,
          assignmentTe: assignments[0]?.instructionsTe ?? undefined,
        });

  if (user.roleName === 'STUDENT') {
    await db.learningWorkspace.upsert({
      where: { studentId_lessonId: { studentId: user.id, lessonId: lesson.id } },
      create: { studentId: user.id, lessonId: lesson.id, visitedAt: new Date() },
      update: { visitedAt: new Date() },
    }).catch(() => {});
  }

  const hasQuizStep = Boolean(state?.steps.some(s => sectionCategory(s.kind) === 'quiz'));
  const quizUnlocked = !state || !hasQuizStep || state.steps.some(s => sectionCategory(s.kind) === 'quiz' && !s.locked);

  if (quizzes.length === 0 && process.env.NODE_ENV !== 'test') {
    await ensureLessonAssessmentEnqueued(lesson.id).catch(() => null);
    kickAssessmentWorker();
  }
  const latestLessonJob = quizzes.length === 0
    ? await db.contentProcessingJob.findFirst({
        where: {
          lessonId: lesson.id,
          status: { in: ['PENDING', 'PROCESSING', 'EXTRACTING', 'GENERATING', 'VALIDATING', 'AWAITING_TRANSCRIPT'] },
        },
        orderBy: { createdAt: 'desc' },
        select: { id: true, status: true, progress: true, sourceName: true, updatedAt: true },
      })
    : null;

  res.json({
    ...summary,
    content: lesson.managed ? {} : safeContent,
    sections: resolvedSections,
    path: state,
    workspace,
    files,
    readingConfirmed: readingFiles.length > 0 && confirmedFiles === readingFiles.length,
    assignments: !state || state.steps.some(s => sectionCategory(s.kind) === 'assignment' && !s.locked) ? assignments : [],
    quizzes: quizUnlocked ? quizzes.map(summarizeQuiz) : [],
    assessmentJobStatus: latestLessonJob,
    progress,
    bookmark,
  });
}));

learning.put('/lessons/:id/progress', roles('STUDENT'), route(async (req, res) => {
  const user = actor(res);
  const progress = await serializable(async tx => {
    const lesson = await accessibleLesson(user, req.params.id, tx);
    ensure(!lesson.dayLearningMaterial, 423, 'Finish learning and pass the day assessment to complete this day.');
    if (lesson.managed) {
      const state = await pathState(user.id, lesson.id, tx);
      ensure(!state.waiting && state.steps.length, 423, state.waitingReason || 'Complete every mandatory section first.');
    } else {
      await requireLegacyReading(tx, user.id, lesson.id);
    }
    const data = { studentId: user.id, lessonId: lesson.id };
    return tx.lessonProgress.upsert({ where: { studentId_lessonId: data }, update: {}, create: data });
  });
  if (process.env.NODE_ENV !== 'test') {
    await ensureLessonAssessmentEnqueued(progress.lessonId).catch(() => null);
    kickAssessmentWorker();
  }
  res.json(progress);
}));

learning.get('/lessons/:id/day-learning', roles('STUDENT'), route(async (req, res) => {
  const user = actor(res);
  const lesson = await accessibleLesson(user, req.params.id);
  ensure(lesson.dayLearningMaterial, 404, 'Day lesson unavailable.');
  const ownActiveAttempt = { studentId: user.id, submittedAt: null, deadline: { gt: new Date() } };
  const [state, quizzes, latestJob, complete] = await Promise.all([
    dayLearningState(user.id, lesson.id),
    db.quiz.findMany({
      where: { lessonId: lesson.id, generationSource: 'AI_DAY', status: 'READY', OR: [
        { isPublished: true, archivedAt: null },
        { attempts: { some: ownActiveAttempt } },
      ] },
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
      select: {
        ...quizFields, isPublished: true, archivedAt: true, preparedLesson: true, learningObjectives: true, keyConcepts: true,
        attempts: { where: { studentId: user.id }, orderBy: { number: 'desc' } },
        questions: { select: { difficulty: true, questionType: true, revision: true } },
      },
    }),
    db.contentProcessingJob.findFirst({
      where: { lessonId: lesson.id, sourceKind: daySourceKind }, orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
      select: { status: true, progress: true },
    }),
    db.lessonProgress.findUnique({ where: { studentId_lessonId: { studentId: user.id, lessonId: lesson.id } } }),
  ]);
  const { published, record, videos, pdfs, materialsReady, files } = state;
  const active = quizzes.find(item => item.isPublished && !item.archivedAt);
  const quiz = quizzes.find(item => item.attempts.some(attempt => !attempt.submittedAt && attempt.deadline > new Date())) ?? active;
  const { preparedLesson: _prepared, learningObjectives: _objectives, keyConcepts: _concepts, ...quizSummary } = quiz ?? {};
  const used = quiz && record?.finishedAt ? await countDayLearningAttempts(user.id, lesson.id, record.attemptsResetAt) : 0;
  const preparedLesson = published ? { ...published.lesson, material: {
    description: published.material.description, objectives: published.material.objectives,
    topics: published.material.topics, minutes: published.material.minutes,
  } } : active?.preparedLesson;
  res.json({
    preparedLesson, learningObjectives: published?.learningObjectives ?? active?.learningObjectives,
    keyConcepts: published?.keyConcepts ?? active?.keyConcepts, materialsReady, videos, pdfs, files, latestJob,
    finishedAt: record?.finishedAt ?? null, completedAt: complete?.completedAt ?? null,
    quiz: quiz && record?.finishedAt ? {
      ...summarizeQuiz({ ...quizSummary, revision: quiz.revision }),
      courseTitle: state.courseTitle, moduleTitle: lesson.module.title,
      lesson: { id: lesson.id, title: lesson.title, day: lesson.day },
      archivedVersion: Boolean(quiz.archivedAt) || !quiz.isPublished,
      attemptsRemaining: Math.max(0, quiz.maxAttempts - used),
    } : null,
  });
}));

learning.post('/lessons/:id/day-learning/finish', roles('STUDENT'), route(async (req, res) => {
  const user = actor(res);
  const record = await serializable(async tx => {
    const lesson = await accessibleLesson(user, req.params.id, tx);
    ensure(lesson.dayLearningMaterial, 404, 'Day lesson unavailable.');
    const { materialsReady, record: existing } = await dayLearningState(user.id, lesson.id, tx);
    if (existing?.finishedAt) return existing;
    ensure(materialsReady, 423, 'Complete the required PDF and video progress before finishing learning.');
    const key = { studentId: user.id, lessonId: lesson.id };
    const finishedAt = new Date();
    return tx.dayLearningRecord.upsert({ where: { studentId_lessonId: key }, create: { ...key, finishedAt }, update: { finishedAt } });
  });
  res.json({ finishedAt: record.finishedAt });
}));

learning.put('/lessons/:id/day-learning/videos/:videoId', roles('STUDENT'), route(async (req, res) => {
  const user = actor(res);
  const input = z.object({
    watchedSeconds: z.number().int().min(0).max(86400),
    durationSeconds: z.number().int().min(1).max(86400),
  }).parse(req.body);
  await serializable(async tx => {
    const lesson = await accessibleLesson(user, req.params.id, tx);
    ensure(lesson.dayLearningMaterial, 404, 'Day lesson unavailable.');
    const state = await dayLearningState(user.id, lesson.id, tx);
    const video = state.videos.find(item => item.id === req.params.videoId);
    ensure(video, 404, 'Video unavailable.');
    const key = { studentId: user.id, lessonId: lesson.id, sectionKey: video.id };
    const data = {
      watchedSeconds: Math.max(video.watchedSeconds, Math.min(input.watchedSeconds, input.durationSeconds)),
      durationSeconds: input.durationSeconds,
    };
    await tx.videoProgress.upsert({ where: { studentId_lessonId_sectionKey: key }, create: { ...key, ...data }, update: data });
  });
  res.status(204).end();
}));

learning.put('/lessons/:id/reading/view', roles('STUDENT'), route(async (req, res) => {
  const input = z.object({ fileId: id, page: z.number().int().min(1).max(20000).optional(), seconds: z.number().int().min(0).max(86400).optional() }).parse(req.body);
  await serializable(tx => recordReadingView(tx, actor(res), id.parse(req.params.id), input));
  res.status(204).end();
}));

learning.post('/lessons/:id/reading/confirm', roles('STUDENT'), route(async (req, res) => {
  const input = z.object({ sectionId: id.optional(), confirmed: z.literal(true) }).parse(req.body);
  const lessonId = id.parse(req.params.id);
  const result = await serializable(tx => confirmLessonReading(tx, actor(res), lessonId, input.sectionId));
  if (process.env.NODE_ENV !== 'test') {
    await ensureLessonAssessmentEnqueued(lessonId).catch(() => null);
    kickAssessmentWorker();
  }
  res.json(result);
}));

learning.put('/lessons/:id/bookmark', roles('STUDENT'), route(async (req, res) => {
  const user = actor(res);
  const lesson = await accessibleLesson(user, req.params.id);
  const { saved } = z.object({ saved: z.boolean() }).parse(req.body);
  const data = { studentId: user.id, lessonId: lesson.id };
  if (saved) await db.bookmark.upsert({ where: { studentId_lessonId: data }, update: {}, create: data });
  else await db.bookmark.deleteMany({ where: data });
  res.json({ saved });
}));

learning.get('/assignments', roles('STUDENT'), route(async (_req, res) => {
  const user = actor(res);
  const [items, access] = await Promise.all([
    db.assignment.findMany({
      where: { lesson: { module: { course: courseScope(user) } } },
      include: { lesson: { select: publicLesson }, submissions: { where: { studentId: user.id }, select: submissionFields } },
      orderBy: { lesson: { day: 'asc' } },
    }),
    lessonAccessMap(user.id),
  ]);
  res.json(items.filter(item => access.has(item.lessonId)).map(item => {
    const state = access.get(item.lessonId)!;
    return { ...item, access: state, ...(state.locked && { instructions: null, instructionsTe: null }) };
  }));
}));

async function lessonAccessMap(studentId: string) {
  const courses = await studentCourses(studentId);
  return new Map(courses.flatMap(course => course.modules.flatMap(module =>
    module.lessons.map(lesson => [lesson.id, lesson.access] as const))));
}

const upload = multer({ storage: multer.memoryStorage(), limits: { fileSize: 5 * 1024 * 1024, files: 1, fields: 1, fieldSize: 16000 } });
learning.post('/assignments/:id/submissions', roles('STUDENT'), upload.single('attachment'), route(async (req, res) => {
  const user = actor(res);
  const { answer } = z.object({ answer: z.string().trim().max(16000).default('') }).parse(req.body);
  ensure(answer || req.file, 400, 'Add an answer or attach a file');
  const fileType = req.file ? fileKind(req.file.originalname, req.file.buffer) : undefined;
  ensure(!req.file || fileType, 400, 'Upload a valid PDF, PNG, JPEG, TXT, or Markdown file');

  let storedKey: string | null = null;
  if (req.file && process.env.TEACHING_S3_BUCKET) {
    storedKey = await storeFile(req.file.buffer, fileType!);
  }

  try {
    const submission = await serializable(async tx => {
      const assignment = await tx.assignment.findFirst({
        where: { id: req.params.id, lesson: { module: { course: courseScope(user) } } },
        include: { lesson: { select: { moduleId: true, module: { select: { courseId: true } } } } },
      });
      ensure(assignment, 404, 'Assignment unavailable');
      await requireLessonRelease(user.id, assignment.lesson.module.courseId, assignment.lesson.moduleId, assignment.lessonId, tx);
      await requireActivity(user.id, assignment.lessonId, 'Assignment', tx);
      ensure(!assignment.dueAt || assignment.dueAt >= new Date(), 409, 'The submission deadline has passed');
      const data = { studentId: user.id, assignmentId: assignment.id };
      const previous = await tx.assignmentSubmission.findUnique({ where: { assignmentId_studentId: data }, select: { gradedAt: true, fileObjectKey: true } });
      ensure(!previous?.gradedAt, 409, 'This submission has already been evaluated');
      const content = {
        answer,
        fileName: req.file ? req.file.originalname.replace(/[^\p{L}\p{N} ._-]/gu, '_').slice(-150) : null,
        fileType: fileType ?? null,
        fileData: req.file && !storedKey ? Uint8Array.from(req.file.buffer) : null,
        fileObjectKey: storedKey,
      };
      const saved = await tx.assignmentSubmission.upsert({
        where: { assignmentId_studentId: data },
        create: { ...data, ...content },
        update: { ...content, submittedAt: new Date() },
        select: submissionFields,
      });
      if (previous?.fileObjectKey && previous.fileObjectKey !== storedKey) {
        await removeFile(previous.fileObjectKey).catch(() => {});
      }
      await finishPath(user.id, assignment.lessonId, tx);
      return saved;
    });
    res.status(201).json(submission);
  } catch (error) {
    if (storedKey) await removeFile(storedKey).catch(() => {});
    throw error;
  }
}));

learning.get('/submissions/:id/file', roles('STUDENT'), route(async (req, res) => {
  const user = actor(res);
  const submission = await db.assignmentSubmission.findFirst({
    where: { id: id.parse(req.params.id), studentId: user.id },
  });
  ensure(submission && submission.fileName && (submission.fileData || submission.fileObjectKey), 404, 'Attachment unavailable');
  const bytes = submission.fileObjectKey ? await readStoredFile(submission.fileObjectKey) : Buffer.from(submission.fileData!);
  ensure(bytes, 404, 'Attachment unavailable');
  res.attachment(submission.fileName).type(submission.fileType ?? 'application/octet-stream').send(bytes);
}));

const listStudentQuizzes = route(async (_req, res) => {
  const user = actor(res);
  if (process.env.NODE_ENV !== 'test') {
    await ensureMissingAssessmentsForStudent(user.id).catch(() => null);
    kickAssessmentWorker();
  }
  const [items, access, reading] = await Promise.all([
    db.quiz.findMany({
      where: {
        lesson: { module: { course: courseScope(user) } },
        OR: [
          { isPublished: true, status: 'READY', archivedAt: null },
          { archivedAt: { not: null }, attempts: { some: { studentId: user.id } } },
        ],
      },
      select: {
        ...quizFields,
        archivedAt: true,
        isPublished: true,
        lesson: { select: { ...publicLesson, dayLearningMaterial: true, dayLearningRecords: { where: { studentId: user.id }, select: { finishedAt: true } }, module: { select: { courseId: true, title: true } } } },
        attempts: { where: { studentId: user.id }, orderBy: { number: 'desc' } },
        questions: { select: { difficulty: true, questionType: true, revision: true } },
      },
      orderBy: [{ lesson: { day: 'asc' } }, { revision: 'desc' }],
    }),
    lessonAccessMap(user.id),
    unfinishedCourseReading(user.id),
  ]);
  const courseTitleMap = new Map((await studentCourses(user.id)).map(c => [c.id, c.title]));
  res.json(items.filter(item => access.has(item.lesson.id) && (!item.lesson.dayLearningMaterial ||
    (item.generationSource === 'AI_DAY' && item.lesson.dayLearningRecords.some(record => record.finishedAt)))).map(item => {
    const { module, dayLearningMaterial: _material, dayLearningRecords: _records, ...lesson } = item.lesson;
    const state = reading.has(module.courseId) && !dayMaterialSchema.safeParse(item.lesson.dayLearningMaterial).data?.generationKey
      ? { locked: true, condition: readingRequiredMessage, unlockAt: null, overridden: false }
      : access.get(lesson.id);
    const { archivedAt, isPublished, ...summary } = summarizeQuiz(item);
    return {
      ...summary,
      archivedVersion: Boolean(archivedAt) || !isPublished,
      courseId: module.courseId,
      courseTitle: courseTitleMap.get(module.courseId) ?? module.title,
      moduleTitle: module.title,
      lesson,
      access: state,
    };
  }));
});
learning.get('/quizzes', roles('STUDENT'), listStudentQuizzes);
learning.get('/assessments', roles('STUDENT'), listStudentQuizzes);

learning.get('/assessment-status', roles('STUDENT'), route(async (req, res) => {
  const user = actor(res);
  const query = z.object({ lessonId: id.optional(), courseId: id.optional() }).parse(req.query);
  if (process.env.NODE_ENV !== 'test') {
    await ensureMissingAssessmentsForStudent(user.id).catch(() => null);
    kickAssessmentWorker();
  }
  const since = new Date(Date.now() - 24 * 60 * 60 * 1000);
  const jobs = await db.contentProcessingJob.findMany({
    where: {
      ...(query.lessonId ? { lessonId: query.lessonId } : {}),
      ...(query.courseId ? { courseId: query.courseId } : {}),
      lesson: { visible: true, module: { course: courseScope(user) } },
      status: { in: ['PENDING', 'PROCESSING', 'EXTRACTING', 'GENERATING', 'VALIDATING', 'AWAITING_TRANSCRIPT'] },
      updatedAt: { gte: since },
    },
    select: {
      id: true,
      courseId: true,
      lessonId: true,
      status: true,
      progress: true,
      sourceName: true,
      updatedAt: true,
      course: { select: { title: true } },
      lesson: { select: { day: true, title: true } },
    },
    orderBy: { updatedAt: 'desc' },
    take: 25,
  });
  const pendingStatuses = new Set(['PENDING', 'PROCESSING', 'EXTRACTING', 'GENERATING', 'VALIDATING']);
  const pendingCount = jobs.filter(j => pendingStatuses.has(j.status)).length;
  const awaitingTranscriptCount = jobs.filter(j => j.status === 'AWAITING_TRANSCRIPT').length;
  res.json({
    pendingCount,
    awaitingTranscriptCount,
    jobs: jobs.map(j => ({
      id: j.id,
      courseId: j.courseId,
      lessonId: j.lessonId,
      status: j.status,
      progress: j.progress,
      sourceName: j.sourceName,
      courseTitle: j.course.title,
      lessonDay: j.lesson.day,
      lessonTitle: j.lesson.title,
      updatedAt: j.updatedAt,
    })),
  });
}));

const getStudentQuizDetail = route(async (req, res) => {
  const user = actor(res);
  const target = await db.quiz.findFirst({
    where: {
      id: id.parse(req.params.id),
      isPublished: true,
      status: 'READY',
      archivedAt: null,
      lesson: { module: { course: courseScope(user) } },
    },
    select: {
      ...quizFields,
      lessonId: true,
      lesson: { select: { ...publicLesson, dayLearningMaterial: true, moduleId: true, module: { select: { courseId: true, title: true, position: true } } } },
      attempts: { where: { studentId: user.id }, orderBy: { number: 'desc' } },
      questions: { select: { difficulty: true, questionType: true, revision: true } },
    },
  });
  ensure(target, 404, 'Quiz unavailable');
  if (!dayMaterialSchema.safeParse(target.lesson.dayLearningMaterial).data?.generationKey) {
    await requireCourseReading(user.id, target.lesson.module.courseId, db);
  }
  await requireLessonRelease(user.id, target.lesson.module.courseId, target.lesson.moduleId, target.lessonId, db);
  const day = await requireDayLearningFinished(user.id, target.lessonId);
  ensure(!day || target.generationSource === 'AI_DAY', 404, 'Day assessment unavailable.');
  const { lesson, ...safeTarget } = target;
  const { dayLearningMaterial: _material, ...safeLesson } = lesson;
  const summary = summarizeQuiz({ ...safeTarget, lesson: safeLesson });
  res.json(summary);
});
learning.get('/quizzes/:id', roles('STUDENT'), getStudentQuizDetail);
learning.get('/assessments/:id', roles('STUDENT'), getStudentQuizDetail);

const startStudentQuiz = route(async (req, res) => {
  const user = actor(res);
  const result = await serializable(async tx => {
    const now = new Date();
    const target = await tx.quiz.findFirst({
      where: {
        id: id.parse(req.params.id),
        status: 'READY',
        lesson: { module: { course: courseScope(user) } },
        OR: [
          { isPublished: true, archivedAt: null },
          { generationSource: 'AI_DAY', attempts: { some: { studentId: user.id, submittedAt: null, deadline: { gt: now } } } },
        ],
      },
      select: { ...quizFields, isPublished: true, archivedAt: true, lessonId: true,
        lesson: { select: { moduleId: true, dayLearningMaterial: true, module: { select: { courseId: true } } } } },
    });
    ensure(target, 404, 'Quiz unavailable');
    const { lesson, isPublished, archivedAt, ...quiz } = target;
    if (!dayMaterialSchema.safeParse(lesson.dayLearningMaterial).data?.generationKey) {
      await requireCourseReading(user.id, lesson.module.courseId, tx);
    }
    await requireLessonRelease(user.id, lesson.module.courseId, lesson.moduleId, target.lessonId, tx);
    const day = await requireDayLearningFinished(user.id, target.lessonId, tx);
    ensure(!day || target.generationSource === 'AI_DAY', 404, 'Day assessment unavailable.');
    if (!day) await requireActivity(user.id, target.lessonId, 'Quiz', tx);
    const previous = await tx.quizAttempt.findFirst({ where: { quizId: quiz.id, studentId: user.id }, orderBy: { number: 'desc' } });
    const ongoing = previous && !previous.submittedAt && previous.deadline > now ? previous : null;
    ensure(ongoing || (isPublished && !archivedAt), 404, 'Quiz unavailable');
    if (!ongoing && previous && !previous.submittedAt) {
      await tx.quizAttempt.update({ where: { id: previous.id }, data: { submittedAt: previous.deadline, score: 0, earnedMarks: 0, passed: false } });
    }
    const used = day ? await countDayLearningAttempts(user.id, target.lessonId, day.attemptsResetAt, tx) : (previous?.number ?? 0);
    if (!ongoing && used >= quiz.maxAttempts) return null;
    const revision = ongoing?.revision ?? quiz.revision;
    const questions = await tx.question.findMany({
      where: { quizId: quiz.id, revision },
      orderBy: { position: 'asc' },
      select: {
        id: true,
        position: true,
        questionType: true,
        difficulty: true,
        marks: true,
        text: true,
        codingSpec: true,
        options: { orderBy: { position: 'asc' }, select: { id: true, text: true } },
      },
    });
    ensure(questions.length, 404, 'Quiz unavailable');
    const totalMarks = questions.reduce((sum, q) => sum + Math.max(1, q.marks || 1), 0);
    const attempt = ongoing ?? await tx.quizAttempt.create({
      data: {
        quizId: quiz.id,
        revision,
        studentId: user.id,
        number: (previous?.number ?? 0) + 1,
        deadline: new Date(now.getTime() + quiz.durationSeconds * 1000),
        totalMarks,
      },
    });
    return { quiz: { ...quiz, totalMarks, revision, questions }, attempt };
  });
  ensure(result, 409, 'No attempts remain for this quiz');
  res.json(result);
});
learning.post('/quizzes/:id/start', roles('STUDENT'), startStudentQuiz);
learning.post('/assessments/:id/start', roles('STUDENT'), startStudentQuiz);

const answerValueSchema = z.union([
  z.string().max(12000),
  z.object({
    optionId: id.optional(),
    textAnswer: z.string().max(12000).optional(),
  }),
]);
const answerRecordSchema = z.record(id, answerValueSchema).refine(value => Object.keys(value).length <= 100);

learning.put('/quiz-attempts/:id/answers', roles('STUDENT'), route(async (req, res) => {
  const { answers } = z.object({ answers: answerRecordSchema }).parse(req.body);
  const user = actor(res);
  const attempt = await db.quizAttempt.findFirst({
    where: { id: id.parse(req.params.id), studentId: user.id, quiz: { lesson: { module: { course: courseScope(user) } } } },
  });
  ensure(attempt, 404, 'Attempt unavailable');
  ensure(!attempt.submittedAt, 409, 'This attempt has already been submitted');
  ensure(attempt.deadline.getTime() >= Date.now(), 409, 'Time expired for this attempt');
  const updated = await db.quizAttempt.update({
    where: { id: attempt.id },
    data: { draftAnswers: answers as Prisma.InputJsonValue },
    select: { id: true, draftAnswers: true },
  });
  res.json(updated);
}));

learning.post('/quiz-attempts/:id/submit', roles('STUDENT'), route(async (req, res) => {
  const { answers } = z.object({ answers: answerRecordSchema }).parse(req.body);
  const user = actor(res);
  const result = await serializable(async tx => {
    const attempt = await tx.quizAttempt.findFirst({ where: { id: req.params.id, studentId: user.id, quiz: { lesson: { module: { course: courseScope(user) } } } }, include: { quiz: true } });
    ensure(attempt, 404, 'Attempt unavailable');
    const lesson = await tx.lesson.findUniqueOrThrow({ where: { id: attempt.quiz.lessonId }, include: { module: true } });
    if (!dayMaterialSchema.safeParse(lesson.dayLearningMaterial).data?.generationKey) {
      await requireCourseReading(user.id, lesson.module.courseId, tx);
    }
    await requireLessonRelease(user.id, lesson.module.courseId, lesson.moduleId, lesson.id, tx);
    const day = await requireDayLearningFinished(user.id, lesson.id, tx);
    ensure(!day || attempt.quiz.generationSource === 'AI_DAY', 404, 'Day assessment unavailable.');
    if (!day) await requireActivity(user.id, lesson.id, 'Quiz', tx);
    if (attempt.submittedAt) return attempt;
    const inTime = attempt.deadline.getTime() >= Date.now();
    const rawAnswers = inTime ? answers : {};
    const questions = await tx.question.findMany({ where: { quizId: attempt.quizId, revision: attempt.revision }, include: { options: true } });
    const qMap = new Map(questions.map(q => [q.id, q]));
    const normalized: Record<string, NormalizedSubmittedAnswer> = {};

    for (const [questionId, val] of Object.entries(rawAnswers)) {
      const question = qMap.get(questionId);
      ensure(question, 400, 'One or more answers are invalid');
      const isChoice = isChoiceQuestionType(question.questionType as Parameters<typeof isChoiceQuestionType>[0]) && question.options.length > 0;
      if (isChoice) {
        const optionId = typeof val === 'string' ? val : val.optionId;
        if (optionId) {
          ensure(question.options.some(option => option.id === optionId), 400, 'One or more answers are invalid');
          normalized[questionId] = { optionId };
        }
      } else {
        const textAnswer = typeof val === 'string' ? val : (val.textAnswer ?? '');
        normalized[questionId] = { textAnswer };
      }
    }

    const totalMarksAll = questions.reduce((sum, q) => sum + Math.max(1, q.marks || 1), 0);
    const scored = inTime
      ? scoreAssessmentSubmission(questions, normalized)
      : { score: 0, earnedMarks: 0, totalMarks: totalMarksAll, gradingStatus: 'AUTO_GRADED' as const, perQuestion: [] };

    const saved = await tx.quizAttempt.update({
      where: { id: attempt.id },
      data: {
        submittedAt: new Date(),
        score: scored.score,
        earnedMarks: scored.earnedMarks,
        totalMarks: scored.totalMarks,
        passed: inTime && scored.score >= attempt.quiz.passPercent,
        gradingStatus: scored.gradingStatus,
        answers: {
          create: scored.perQuestion.map(item => ({
            questionId: item.questionId,
            optionId: item.optionId,
            textAnswer: item.textAnswer,
            isCorrect: item.isCorrect,
            marksAwarded: item.marksAwarded,
            feedback: item.feedback,
          })),
        },
      },
    });
    if (day && saved.passed) {
      const key = { studentId: user.id, lessonId: lesson.id };
      const firstCompletion = await tx.lessonProgress.createMany({ data: key, skipDuplicates: true });
      if (firstCompletion.count) {
        await audit(tx, user, 'learning.day_passed', lesson.id);
        const [course] = await studentCourses(user.id, lesson.module.courseId, tx);
        const days = course?.modules.flatMap(module => module.lessons) ?? [];
        const next = days.slice(days.findIndex(item => item.id === lesson.id) + 1)
          .find(item => !item.progress.length && !item.access.locked && !item.access.overridden);
        if (next) await audit(tx, user, 'learning.day_unlock', next.id);
        if (days.length && days.every(item => item.progress.length)) await audit(tx, user, 'learning.day_course_completed', lesson.module.courseId);
      }
    }
    if (!day) await finishPath(user.id, lesson.id, tx);
    return saved;
  });
  res.json({
    id: result.id,
    score: result.score,
    earnedMarks: result.earnedMarks,
    totalMarks: result.totalMarks,
    passed: result.passed,
    gradingStatus: result.gradingStatus,
  });
}));

learning.get('/quiz-attempts/:id', roles('STUDENT'), route(async (req, res) => {
  const user = actor(res);
  const attempt = await db.quizAttempt.findFirst({ where: { id: req.params.id, studentId: user.id, submittedAt: { not: null } }, include: { answers: true, quiz: true } });
  ensure(attempt, 404, 'Attempt results unavailable');
  await accessibleLesson(user, attempt.quiz.lessonId);
  const submittedCount = await db.quizAttempt.count({
    where: { quizId: attempt.quizId, studentId: user.id, submittedAt: { not: null } },
  });
  const dayCourse = attempt.quiz.generationSource === 'AI_DAY' && attempt.quiz.courseId
    ? await db.course.findUnique({ where: { id: attempt.quiz.courseId }, select: { dayLearningPolicy: true } })
    : null;
  const policy = dayCourse?.dayLearningPolicy ? dayLearningPolicySchema.parse(dayCourse.dayLearningPolicy) : null;
  const resetRecord = policy ? await db.dayLearningRecord.findUnique({
    where: { studentId_lessonId: { studentId: user.id, lessonId: attempt.quiz.lessonId } }, select: { attemptsResetAt: true },
  }) : null;
  const attemptsUsed = policy ? await countDayLearningAttempts(user.id, attempt.quiz.lessonId, resetRecord?.attemptsResetAt ?? null) : submittedCount;
  const revealExplanations = attempt.quiz.generationSource !== 'MANUAL'
    && (policy?.revealExplanations ?? true) && (Boolean(attempt.passed) || attemptsUsed >= attempt.quiz.maxAttempts);

  const questions = await db.question.findMany({
    where: { quizId: attempt.quizId, revision: attempt.revision },
    orderBy: { position: 'asc' },
    select: {
      id: true,
      position: true,
      questionType: true,
      difficulty: true,
      marks: true,
      topic: true,
      sourceReference: true,
      text: true,
      codingSpec: true,
      ...(revealExplanations ? { explanation: true, correctAnswerText: true, rubric: true } : {}),
      options: {
        orderBy: { position: 'asc' },
        select: {
          id: true,
          text: true,
          ...(revealExplanations ? { correct: true } : {}),
        },
      },
    },
  });
  res.json({
    id: attempt.id,
    score: attempt.score,
    earnedMarks: attempt.earnedMarks,
    totalMarks: attempt.totalMarks,
    passed: attempt.passed,
    gradingStatus: attempt.gradingStatus,
    explanationsPermitted: revealExplanations,
    answers: attempt.answers,
    quiz: {
      id: attempt.quizId,
      title: attempt.quiz.title,
      passPercent: attempt.quiz.passPercent,
      totalMarks: attempt.quiz.totalMarks,
      questions,
    },
  });
}));

learning.get('/announcements', route(async (_req, res) => {
  res.json(await db.announcement.findMany({ where: { OR: [{ courseId: null }, { course: courseScope(actor(res)) }] }, orderBy: { createdAt: 'desc' }, include: { author: { select: { name: true } } } }));
}));
learning.get('/notifications', route(async (_req, res) => {
  res.json(await db.notification.findMany({ where: { userId: actor(res).id }, orderBy: { createdAt: 'desc' }, take: 100 }));
}));
learning.patch('/notifications/:id', route(async (req, res) => {
  const result = await db.notification.updateMany({ where: { id: req.params.id, userId: actor(res).id }, data: { readAt: new Date() } });
  ensure(result.count, 404, 'Notification unavailable');
  res.status(204).end();
}));
learning.get('/attendance', roles('STUDENT'), route(async (_req, res) => {
  const user = actor(res);
  res.json(await db.attendance.findMany({
    where: { studentId: user.id, lesson: { module: { course: courseScope(user) } } },
    include: { lesson: { select: publicLesson } },
    orderBy: { lesson: { day: 'asc' } },
  }));
}));
learning.get('/certificates', roles('STUDENT'), route(async (_req, res) => {
  res.json(await db.certificate.findMany({ where: { studentId: actor(res).id }, orderBy: { issuedAt: 'desc' } }));
}));
learning.post('/certificates/:courseId', roles('STUDENT'), route(async (req, res) => {
  const user = actor(res);
  const certificate = await serializable(async tx => {
    const course = await tx.course.findFirst({ where: { id: req.params.courseId, ...courseScope(user) } });
    ensure(course, 404, 'Course unavailable');
    const existing = await tx.certificate.findUnique({ where: { courseId_studentId: { courseId: course.id, studentId: user.id } } });
    ensure(!existing?.revokedAt, 409, 'This certificate has been revoked');
    if (existing) return existing;
    const lesson = { module: { courseId: course.id }, visible: true };
    const [total, completed, requiredQuizzes, missingAssignments, threshold, attendance, present] = await Promise.all([
      tx.lesson.count({ where: lesson }),
      tx.lessonProgress.count({ where: { studentId: user.id, lesson } }),
      course.requireRequiredQuizzes
        ? tx.quiz.findMany({
            where: { lesson, required: true, isPublished: true, status: 'READY', archivedAt: null },
            select: { id: true, versionGroupId: true },
          })
        : Promise.resolve([]),
      course.requireAllAssignments
        ? tx.assignment.count({ where: { lesson, submissions: { none: { studentId: user.id } } } })
        : Promise.resolve(0),
      tx.setting.findUnique({ where: { key: 'certificateAttendancePercent' } }),
      tx.attendance.count({ where: { studentId: user.id, lesson, status: { not: 'EXCUSED' } } }),
      tx.attendance.count({ where: { studentId: user.id, lesson, status: 'PRESENT' } }),
    ]);
    let outstanding = 0;
    if (requiredQuizzes.length) {
      const passedAttempts = await tx.quizAttempt.findMany({
        where: { studentId: user.id, passed: true, quiz: { lesson } },
        select: { quizId: true, quiz: { select: { versionGroupId: true } } },
      });
      const passedQuizIds = new Set(passedAttempts.map(a => a.quizId));
      const passedGroups = new Set(passedAttempts.map(a => a.quiz.versionGroupId).filter(Boolean));
      outstanding = requiredQuizzes.filter(q => !passedQuizIds.has(q.id) && (!q.versionGroupId || !passedGroups.has(q.versionGroupId))).length;
    }
    ensure(!course.requireAllLessons || (total > 0 && completed === total), 409, 'Complete every lesson and pass all required assessments');
    ensure(outstanding === 0 && missingAssignments === 0, 409, 'Complete every lesson and pass all required assessments');
    const requiredAttendance = course.minAttendancePercent ?? Number(threshold?.value ?? 0);
    ensure(!requiredAttendance || (attendance > 0 && (present * 100) / attendance >= requiredAttendance), 409, 'Attendance is below the certificate requirement');
    return tx.certificate.create({ data: { courseId: course.id, studentId: user.id, studentName: user.name, courseTitle: course.title, duration: course.duration } });
  });
  res.status(201).json(certificate);
}));
learning.get('/certificates/:id/pdf', route(async (req, res) => {
  const user = actor(res);
  const certificate = await db.certificate.findFirst({ where: { id: req.params.id, revokedAt: null, ...(user.roleName === 'ADMIN' ? {} : { studentId: user.id }) } });
  ensure(certificate, 404, 'Certificate unavailable');
  res.attachment('one-ai-certificate-' + certificate.id + '.pdf');
  const pdf = new PDFDocument({ size: 'A4', layout: 'landscape', margin: 58 });
  pdf.pipe(res);
  pdf.rect(20, 20, 802, 555).lineWidth(3).stroke('#2747aa');
  pdf.font('Helvetica-Bold').fillColor('#2747aa').fontSize(20).text('ONE AI TRAINING CENTER', 58, 100, { align: 'center' });
  pdf.moveDown(0.75).fillColor('#172240').fontSize(42).text('Certificate of Completion', { align: 'center' });
  pdf.font('Helvetica').fontSize(14).moveDown().text('Presented to', { align: 'center' });
  pdf.font(teluguFont).fontSize(34).moveDown(0.4).text(certificate.studentName, { align: 'center' });
  pdf.font(teluguFont).fontSize(18).moveDown().text(certificate.courseTitle + ' | ' + certificate.duration + ' days', { align: 'center' });
  pdf.font('Helvetica').fontSize(13).moveDown(2).text('Completed ' + certificate.issuedAt.toISOString().slice(0, 10), { align: 'center' });
  pdf.moveDown(0.6).text('Certificate ID ' + certificate.id, { align: 'center' });
  pdf.end();
}));
