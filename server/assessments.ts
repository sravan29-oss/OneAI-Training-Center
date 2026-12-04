import { Router } from 'express';
import type { Prisma } from '@prisma/client';
import { materialGenerationOptions, preparedLessonSchema, publishedDayLearningSchema } from '../shared/day-learning.js';
import { z } from 'zod';
import {
  assessmentDifficulties,
  assessmentPublishModes,
  assessmentQuestionTypes,
  autoAssessmentPolicySchema,
  codingSpecSchema,
  isChoiceQuestionType,
  normalizeDifficultyLabel,
} from '../shared/assessment.js';
import { actor, audit, courseScope, db, ensure, id, label, numeric, roles, route, serializable, verifyLogin } from './core.js';
import { accessibleLesson } from './course-access.js';
import { extractLessonTextDetails, extractMaterialByMime, sha256Hex } from './content-extractor.js';
import { readStoredFile } from './teaching-storage.js';
import { enqueueDayLearning, enqueueLessonAssessmentJob, getAutoAssessmentConfig, kickAssessmentWorker, processJobById } from './assessment-jobs.js';
import { sectionCategory, sectionsSchema } from '../shared/studio.js';
import { finishPath } from './studio-access.js';
import { daySourceKind } from './day-learning-sources.js';

export const assessmentsRouter = Router();
assessmentsRouter.use(verifyLogin);
const staff = roles('FACULTY', 'ADMIN');
const admin = roles('ADMIN');

const adminAssessmentInclude = {
  course: { select: { id: true, title: true } },
  module: { select: { id: true, position: true, title: true } },
  lesson: { select: { id: true, day: true, title: true } },
  _count: { select: { attempts: true } },
  questions: {
    orderBy: { position: 'asc' as const },
    include: { options: { orderBy: { position: 'asc' as const } }, sourceEvidence: { select: { questionId: true } } },
  },
} as const;

function serializeAdminAssessment<T extends {
  revision: number;
  questions: { revision: number; options: unknown[]; sourceEvidence: { questionId: string } | null }[];
}>(quiz: T) {
  const active = quiz.questions.filter(q => q.revision === quiz.revision);
  return {
    ...quiz,
    evidenceVerified: active.length >= 2 && active.every(question => question.sourceEvidence),
    questions: active.map(({ sourceEvidence, ...question }) => question),
  };
}

// List assessments scoped to staff courses
assessmentsRouter.get('/assessments', staff, route(async (req, res) => {
  const user = actor(res);
  const query = z.object({
    lessonId: id.optional(),
    courseId: id.optional(),
    published: z.enum(['true', 'false']).optional(),
    includeArchived: z.enum(['true', 'false']).optional(),
  }).parse(req.query);

  const items = await db.quiz.findMany({
    where: {
      ...(query.lessonId ? { lessonId: query.lessonId } : {}),
      ...(query.published !== undefined ? { isPublished: query.published === 'true' } : {}),
      ...(query.includeArchived === 'true' ? {} : { archivedAt: null }),
      lesson: { module: { ...(query.courseId && { courseId: query.courseId }), course: courseScope(user) } },
    },
    include: adminAssessmentInclude,
    orderBy: [{ updatedAt: 'desc' }, { revision: 'desc' }],
  });

  res.json(items.map(serializeAdminAssessment));
}));

assessmentsRouter.get('/lessons/:id/assessments', staff, route(async (req, res) => {
  const lesson = await accessibleLesson(actor(res), req.params.id);
  const items = await db.quiz.findMany({
    where: { lessonId: lesson.id },
    include: adminAssessmentInclude,
    orderBy: [{ archivedAt: 'asc' }, { revision: 'desc' }, { createdAt: 'desc' }],
  });
  res.json(items.map(serializeAdminAssessment));
}));

assessmentsRouter.get('/assessments/:id', staff, route(async (req, res) => {
  const item = await db.quiz.findFirst({
    where: { id: id.parse(req.params.id), lesson: { module: { course: courseScope(actor(res)) } } },
    include: {
      ...adminAssessmentInclude,
      jobs: { orderBy: { createdAt: 'desc' }, take: 5 },
    },
  });
  ensure(item, 404, 'Assessment unavailable');
  res.json(serializeAdminAssessment(item));
}));

assessmentsRouter.get('/lessons/:id/assessment-jobs', staff, route(async (req, res) => {
  const lesson = await accessibleLesson(actor(res), req.params.id);
  if (process.env.NODE_ENV !== 'test') {
    kickAssessmentWorker();
  }
  const jobs = await db.contentProcessingJob.findMany({
    where: { lessonId: lesson.id },
    include: {
      assessment: {
        select: {
          id: true,
          title: true,
          revision: true,
          isPublished: true,
          status: true,
          totalMarks: true,
          generationSource: true,
        },
      },
    },
    orderBy: { createdAt: 'desc' },
    take: 30,
  });
  res.json(jobs);
}));

assessmentsRouter.get('/assessments/jobs/list', staff, route(async (req, res) => {
  const user = actor(res);
  const courseId = id.optional().parse(req.query.courseId);
  const jobs = await db.contentProcessingJob.findMany({
    where: {
      course: courseScope(user),
      ...(courseId ? { courseId } : {}),
    },
    include: {
      lesson: { select: { id: true, day: true, title: true } },
      assessment: { select: { id: true, title: true, revision: true, isPublished: true, status: true, totalMarks: true } },
    },
    orderBy: { createdAt: 'desc' },
    take: 50,
  });
  res.json(jobs);
}));

assessmentsRouter.get('/assessment-jobs/:jobId', staff, route(async (req, res) => {
  const job = await db.contentProcessingJob.findFirst({
    where: { id: id.parse(req.params.jobId), course: courseScope(actor(res)) },
    include: {
      lesson: { select: { id: true, day: true, title: true } },
      assessment: { select: { id: true, title: true, revision: true, isPublished: true, status: true, totalMarks: true } },
    },
  });
  ensure(job, 404, 'Processing job unavailable');
  res.json(job);
}));

// Trigger or regenerate AI assessment (ADMIN ONLY)
async function handleGenerateRequest(
  req: { params: Record<string, string>; body: unknown },
  res: Parameters<Parameters<typeof route>[0]>[1],
  defaultForce: boolean,
) {
  const user = actor(res);
  const lesson = await accessibleLesson(user, req.params.id);
  const body = z.object({
    contentId: id.optional(),
    sourceKind: z.enum(['FILE', 'COURSE_RESOURCE', 'LESSON_TEXT', 'VIDEO_URL']).optional(),
    forceRegenerate: z.boolean().optional(),
    policy: autoAssessmentPolicySchema.partial().optional(),
    publishMode: z.enum(assessmentPublishModes).optional(),
  }).parse(req.body ?? {});

  const forceRegenerate = body.forceRegenerate ?? defaultForce;
  if (lesson.dayLearningMaterial) {
    const result = await enqueueDayLearning(lesson.id, user.id, forceRegenerate);
    ensure(result?.job, 422, 'Add learning materials and enable automatic generation before generating a day assessment.');
    res.status(result.deduplicated ? 200 : 202).json(result);
    return;
  }
  let sourceKind = body.sourceKind;
  let contentId = body.contentId;
  let sourceName = lesson.title;
  let sourceHash = '';

  if (contentId && (!sourceKind || sourceKind === 'FILE')) {
    const tf = await db.teachingFile.findFirst({ where: { id: contentId, lessonId: lesson.id } });
    if (tf) {
      sourceKind = 'FILE';
      sourceName = tf.title || tf.name;
      const bytes = await readStoredFile(tf.objectKey);
      sourceHash = sha256Hex(bytes ?? `${tf.id}:${tf.updatedAt.toISOString()}`);
    } else {
      const cr = await db.courseResource.findFirst({
        where: { id: contentId, lessonId: lesson.id },
        include: { teachingFile: true },
      });
      ensure(cr, 404, 'Selected learning resource is unavailable for this lesson.');
      sourceKind = 'COURSE_RESOURCE';
      sourceName = cr.title || cr.fileName || lesson.title;
      const bytes = cr.teachingFile
        ? await readStoredFile(cr.teachingFile.objectKey)
        : cr.objectKey
          ? await readStoredFile(cr.objectKey)
          : null;
      sourceHash = sha256Hex(bytes ?? `${cr.id}:${cr.updatedAt.toISOString()}`);
    }
  } else if (!sourceKind) {
    // Prefer substantive lesson text if present; otherwise pick latest uploaded teaching file or course resource.
    const textCheck = extractLessonTextDetails(lesson);
    if (textCheck.ok) {
      sourceKind = 'LESSON_TEXT';
      sourceName = `Day ${lesson.day} · ${lesson.title}`;
      sourceHash = textCheck.sourceHash;
    } else {
      const latestFile = await db.teachingFile.findFirst({
        where: { lessonId: lesson.id },
        orderBy: [{ createdAt: 'desc' }],
      });
      if (latestFile) {
        sourceKind = 'FILE';
        contentId = latestFile.id;
        sourceName = latestFile.title || latestFile.name;
        const bytes = await readStoredFile(latestFile.objectKey);
        sourceHash = sha256Hex(bytes ?? `${latestFile.id}:${latestFile.updatedAt.toISOString()}`);
      } else {
        const latestResource = await db.courseResource.findFirst({
          where: { lessonId: lesson.id },
          orderBy: [{ createdAt: 'desc' }],
          include: { teachingFile: true },
        });
        if (latestResource) {
          sourceKind = latestResource.kind === 'VIDEO' && latestResource.url ? 'VIDEO_URL' : 'COURSE_RESOURCE';
          contentId = latestResource.id;
          sourceName = latestResource.title || latestResource.fileName || lesson.title;
          const bytes = latestResource.objectKey ? await readStoredFile(latestResource.objectKey) : null;
          sourceHash = sha256Hex(bytes ?? latestResource.url ?? latestResource.description ?? latestResource.id);
        } else {
          const liveParsed = sectionsSchema.safeParse(lesson.live);
          const draftParsed = sectionsSchema.safeParse(lesson.draft);
          const secs = draftParsed.success && draftParsed.data.length ? draftParsed.data : liveParsed.success ? liveParsed.data : [];
          const videoSec = secs.find(s => sectionCategory(s.kind) === 'video' && Boolean(s.url?.trim()));
          if (videoSec?.url) {
            sourceKind = 'VIDEO_URL';
            contentId = 'section:' + videoSec.id;
            sourceName = videoSec.title || lesson.title;
            sourceHash = sha256Hex(videoSec.url);
          } else {
            const courseFile = await db.courseResource.findFirst({
              where: {
                courseId: lesson.module.courseId,
                lessonId: null,
                OR: [{ objectKey: { not: null } }, { kind: 'VIDEO', url: { not: '' } }],
              },
              orderBy: [{ position: 'asc' }, { createdAt: 'desc' }],
            });
            ensure(courseFile, 400, textCheck.errorMessage || 'Upload learning material or add lesson text first.');
            sourceKind = courseFile.kind === 'VIDEO' && courseFile.url ? 'VIDEO_URL' : 'COURSE_RESOURCE';
            contentId = courseFile.id;
            sourceName = courseFile.title || courseFile.fileName || lesson.title;
            const bytes = courseFile.objectKey ? await readStoredFile(courseFile.objectKey) : null;
            sourceHash = sha256Hex(bytes ?? courseFile.url ?? courseFile.id);
          }
        }
      }
    }
  } else if (sourceKind === 'LESSON_TEXT') {
    const textCheck = extractLessonTextDetails(lesson);
    ensure(textCheck.ok, 400, textCheck.errorMessage || 'Add substantive lesson text first.');
    sourceName = `Day ${lesson.day} · ${lesson.title}`;
    sourceHash = textCheck.sourceHash;
  }

  const currentConfig = await getAutoAssessmentConfig();
  const effectivePolicy = body.policy
    ? autoAssessmentPolicySchema.parse({ ...currentConfig.policy, ...body.policy })
    : undefined;

  const enqueued = await enqueueLessonAssessmentJob({
    lessonId: lesson.id,
    contentId,
    sourceKind: sourceKind!,
    sourceName,
    sourceHash,
    triggeredById: user.id,
    forceRegenerate,
    policyOverride: effectivePolicy,
    bypassEnabledCheck: true,
  });

  if (enqueued.job && body.publishMode) {
    await db.contentProcessingJob.update({
      where: { id: enqueued.job.id },
      data: {
        configSnapshot: {
          policy: effectivePolicy ?? currentConfig.policy,
          publishMode: body.publishMode,
        },
      },
    });
  }

  res.status(enqueued.deduplicated ? 200 : 202).json(enqueued);
}

assessmentsRouter.post('/lessons/:id/assessments/generate', admin, route((req, res) => handleGenerateRequest(req, res, false)));
assessmentsRouter.post('/lessons/:id/assessments/regenerate', admin, route((req, res) => handleGenerateRequest(req, res, true)));

assessmentsRouter.post('/assessment-jobs/:jobId/retry', admin, route(async (req, res) => {
  const user = actor(res);
  const job = await db.contentProcessingJob.findFirst({
    where: { id: id.parse(req.params.jobId), course: courseScope(user) },
  });
  ensure(job, 404, 'Processing job unavailable');
  ensure(
    job.status === 'FAILED' || job.status === 'CANCELLED' || job.status === 'AWAITING_TRANSCRIPT',
    409,
    'Only failed, cancelled, or awaiting-transcript jobs can be retried.',
  );
  if (job.sourceKind === daySourceKind) {
    const options = materialGenerationOptions.parse((job.configSnapshot as { generation?: unknown })?.generation ?? {});
    const result = await enqueueDayLearning(job.lessonId, user.id, true, { ...options, resumeFailed: true });
    ensure(result?.job, 422, 'Add learning materials before retrying.');
    if (result.job.status === 'PENDING' && process.env.NODE_ENV === 'test') {
      await processJobById(result.job.id, { retryDelayMs: 5 });
    }
    res.json(await db.contentProcessingJob.findUnique({ where: { id: result.job.id } }));
    return;
  }

  const updated = await db.contentProcessingJob.update({
    where: { id: job.id },
    data: {
      status: 'PENDING',
      progress: 5,
      stageMessage: 'Manual retry requested by administrator.',
      errorMessage: null,
      nextRetryAt: new Date(),
      lockedAt: null,
      completedAt: null,
      retryCount: 0,
      forceRegenerate: true,
    },
  });
  if (process.env.NODE_ENV !== 'test') {
    kickAssessmentWorker();
  } else {
    await processJobById(updated.id, { retryDelayMs: 5 }).catch(() => {});
  }
  res.json(await db.contentProcessingJob.findUnique({ where: { id: updated.id } }));
}));

assessmentsRouter.post('/assessment-jobs/:jobId/cancel', admin, route(async (req, res) => {
  const user = actor(res);
  const job = await db.contentProcessingJob.findFirst({
    where: { id: id.parse(req.params.jobId), course: courseScope(user) },
  });
  ensure(job, 404, 'Processing job unavailable');
  ensure(!['READY', 'FAILED', 'CANCELLED', 'AWAITING_TRANSCRIPT'].includes(job.status), 409, 'This job has already finished.');
  const updated = await db.contentProcessingJob.update({
    where: { id: job.id },
    data: { status: 'CANCELLED', lockedAt: null, completedAt: new Date(), stageMessage: 'Cancelled by administrator.' },
  });
  res.json(updated);
}));

assessmentsRouter.post('/assessments/:id/publish', admin, route(async (req, res) => {
  const user = actor(res);
  const assessmentId = id.parse(req.params.id);
  const published = await serializable(async tx => {
    const target = await tx.quiz.findFirst({
      where: { id: assessmentId, lesson: { module: { course: courseScope(user) } } },
      include: { _count: { select: { questions: true } }, lesson: { select: { visible: true, publishedDayLearning: true } } },
    });
    ensure(target, 404, 'Assessment unavailable');
    ensure(target.status === 'READY', 409, 'Only validated READY assessments can be published.');
    ensure(target.generationSource !== 'AI_DAY' || target.preparedLesson, 409, 'Publish this assessment with its generated lesson from the course plan.');
    ensure(target._count.questions >= 2, 422, 'At least 2 validated questions are required before publishing.');
    if (target.generationSource === 'AI_DAY' && !target.isPublished) {
      const published = publishedDayLearningSchema.safeParse(target.lesson.publishedDayLearning).data;
      ensure(target.lesson.visible && published?.assessmentId === target.id, 409, 'Publish this day and its assessment from the course generation plan.');
      const count = await tx.question.count({ where: { quizId: target.id, revision: target.revision } });
      const verified = await tx.questionSourceEvidence.count({ where: { question: { quizId: target.id, revision: target.revision } } });
      ensure(count >= 2 && verified === count, 409, 'Regenerate this assessment to validate its source evidence before publishing.');
    }

    // Archive active prior AI versions on the same lesson without altering their student attempts.
    if (target.generationSource !== 'MANUAL') {
      await tx.quiz.updateMany({
        where: {
          lessonId: target.lessonId,
          id: { not: target.id },
          generationSource: { not: 'MANUAL' },
          archivedAt: null,
        },
        data: { isPublished: false, archivedAt: new Date() },
      });
    }

    const updated = await tx.quiz.update({
      where: { id: target.id },
      data: { isPublished: true, archivedAt: null },
      include: adminAssessmentInclude,
    });
    await audit(tx, user, 'assessment.publish', target.id);
    return updated;
  });
  res.json(serializeAdminAssessment(published));
}));

assessmentsRouter.post('/assessments/:id/unpublish', admin, route(async (req, res) => {
  const user = actor(res);
  const assessmentId = id.parse(req.params.id);
  const updated = await serializable(async tx => {
    const target = await tx.quiz.findFirst({
      where: { id: assessmentId, lesson: { module: { course: courseScope(user) } } },
    });
    ensure(target, 404, 'Assessment unavailable');
    const saved = await tx.quiz.update({
      where: { id: target.id },
      data: { isPublished: false },
      include: adminAssessmentInclude,
    });
    await audit(tx, user, 'assessment.unpublish', target.id);
    return saved;
  });
  res.json(serializeAdminAssessment(updated));
}));

const updateAssessmentSchema = z.object({
  preparedLesson: preparedLessonSchema.optional(),
  title: label.optional(),
  durationSeconds: numeric(30, 14400).optional(),
  passPercent: numeric(1, 100).optional(),
  maxAttempts: numeric(1, 20).optional(),
  required: z.boolean().optional(),
  questions: z.array(z.object({
    text: z.string().trim().min(5).max(3000),
    questionType: z.enum(assessmentQuestionTypes).default('MCQ'),
    difficulty: z.string().default('FOUNDATION'),
    marks: numeric(1, 100).default(1),
    topic: z.string().trim().max(200).default(''),
    sourceReference: z.string().trim().max(300).default(''),
    explanation: z.string().trim().min(5).max(3000),
    correctAnswerText: z.string().trim().max(4000).default(''),
    rubric: z.string().trim().max(2000).default(''),
    codingSpec: codingSpecSchema.nullable().optional(),
    options: z.array(z.string().trim().min(1).max(600)).max(8).default([]),
    correct: numeric(0, 7).nullable().optional(),
  })).min(2).max(100).optional(),
});

assessmentsRouter.patch('/assessments/:id', admin, route(async (req, res) => {
  const user = actor(res);
  const data = updateAssessmentSchema.parse(req.body);
  const assessmentId = id.parse(req.params.id);

  const updated = await serializable(async tx => {
    const quiz = await tx.quiz.findFirst({
      where: { id: assessmentId, lesson: { module: { course: courseScope(user) } } },
      include: { _count: { select: { attempts: true } } },
    });
    ensure(quiz, 404, 'Assessment unavailable');
    ensure(
      !quiz._count.attempts || (data.passPercent === undefined && data.durationSeconds === undefined),
      409,
      'Scoring and time limit are locked once student attempts exist.',
    );

    const { questions, preparedLesson, ...changes } = data;
    ensure(quiz.generationSource !== 'AI_DAY' || changes.required !== false, 400, 'Day assessments are required.');
    if (preparedLesson) ensure(quiz.generationSource === 'AI_DAY' && quiz.preparedLesson && typeof quiz.preparedLesson === 'object' && !Array.isArray(quiz.preparedLesson), 400, 'A prepared day lesson is required.');
    const existingPrepared = quiz.preparedLesson as Prisma.JsonObject | null;
    const meta = { ...changes, ...(preparedLesson && { preparedLesson: { ...existingPrepared, ...preparedLesson } }) };
    if (questions && quiz.generationSource === 'AI_DAY') {
      const verified = await tx.questionSourceEvidence.count({ where: { question: { quizId: quiz.id, revision: quiz.revision } } });
      ensure(!verified, 409, 'Regenerate the assessment to change its evidence-validated questions.');
      for (const question of questions) {
        ensure(question.questionType === 'MCQ' && question.options.length === 4 &&
          new Set(question.options.map(option => option.toLowerCase())).size === 4 && question.correct != null && question.correct < 4,
        400, 'Each day assessment question needs four distinct options and one correct answer.');
        question.correctAnswerText = question.options[question.correct];
      }
    }
    if (!questions) {
      const saved = await tx.quiz.update({ where: { id: quiz.id }, data: meta, include: adminAssessmentInclude });
      await audit(tx, user, 'assessment.update', quiz.id);
      return saved;
    }

    const nextRevision = quiz._count.attempts ? quiz.revision + 1 : quiz.revision;
    if (!quiz._count.attempts) {
      await tx.question.deleteMany({ where: { quizId: quiz.id } });
    }
    const totalMarks = questions.reduce((sum, q) => sum + (q.marks || 1), 0);

    const saved = await tx.quiz.update({
      where: { id: quiz.id },
      data: {
        ...meta,
        revision: nextRevision,
        totalMarks,
        questions: {
          create: questions.map((q, index) => {
            const hasChoices = isChoiceQuestionType(q.questionType) && q.options.length >= 2;
            const correctIdx = q.correct ?? 0;
            return {
              position: index + 1,
              revision: nextRevision,
              questionType: q.questionType,
              difficulty: normalizeDifficultyLabel(q.difficulty),
              marks: q.marks,
              topic: q.topic,
              sourceReference: q.sourceReference,
              text: q.text,
              explanation: q.explanation,
              correctAnswerText: q.correctAnswerText || (hasChoices ? q.options[correctIdx] ?? '' : ''),
              rubric: q.rubric,
              codingSpec: q.codingSpec ?? undefined,
              options: hasChoices
                ? {
                    create: q.options.map((optText, optIndex) => ({
                      position: optIndex + 1,
                      text: optText,
                      correct: optIndex === correctIdx,
                    })),
                  }
                : undefined,
            };
          }),
        },
      },
      include: adminAssessmentInclude,
    });
    await audit(tx, user, 'assessment.update_questions', quiz.id);
    return saved;
  });

  res.json(serializeAdminAssessment(updated));
}));

assessmentsRouter.delete('/assessments/:id', admin, route(async (req, res) => {
  const user = actor(res);
  const assessmentId = id.parse(req.params.id);
  await serializable(async tx => {
    const target = await tx.quiz.findFirst({
      where: { id: assessmentId, lesson: { module: { course: courseScope(user) } } },
      include: { _count: { select: { attempts: true } } },
    });
    ensure(target, 404, 'Assessment unavailable');
    ensure(!target.isPublished, 409, 'Unpublish this assessment before deleting it.');
    ensure(target._count.attempts === 0, 409, 'Cannot delete an assessment that already has historical student attempts.');
    await tx.quiz.delete({ where: { id: target.id } });
    await audit(tx, user, 'assessment.delete', target.id);
  });
  res.status(204).end();
}));

// Instructor / Admin grading endpoint for short-answer and coding responses inside an attempt
assessmentsRouter.get('/assessments/:id/submissions', staff, route(async (req, res) => {
  const user = actor(res);
  const quiz = await db.quiz.findFirst({
    where: { id: id.parse(req.params.id), lesson: { module: { course: courseScope(user) } } },
    select: { id: true, title: true, totalMarks: true, passPercent: true },
  });
  ensure(quiz, 404, 'Assessment unavailable');
  const attempts = await db.quizAttempt.findMany({
    where: { quizId: quiz.id, submittedAt: { not: null } },
    orderBy: [{ gradingStatus: 'desc' }, { submittedAt: 'desc' }],
    include: {
      student: { select: { user: { select: { id: true, name: true, email: true } } } },
      answers: {
        include: {
          question: {
            select: {
              id: true,
              position: true,
              questionType: true,
              text: true,
              marks: true,
              rubric: true,
              correctAnswerText: true,
            },
          },
          option: { select: { id: true, text: true, correct: true } },
        },
      },
    },
    take: 100,
  });
  res.json({ quiz, attempts });
}));

assessmentsRouter.patch('/quiz-answers/:attemptId/:questionId', staff, route(async (req, res) => {
  const user = actor(res);
  const input = z.object({
    marksAwarded: numeric(0, 100),
    feedback: z.string().trim().max(2000).default(''),
  }).parse(req.body);

  const result = await serializable(async tx => {
    const attempt = await tx.quizAttempt.findFirst({
      where: {
        id: id.parse(req.params.attemptId),
        submittedAt: { not: null },
        quiz: { lesson: { module: { course: courseScope(user) } } },
      },
      include: { quiz: true },
    });
    ensure(attempt, 404, 'Submitted attempt unavailable');

    const question = await tx.question.findFirst({
      where: { id: id.parse(req.params.questionId), quizId: attempt.quizId, revision: attempt.revision },
    });
    ensure(question, 404, 'Question unavailable for this attempt revision');
    ensure(input.marksAwarded <= question.marks, 400, `Marks cannot exceed question maximum (${question.marks}).`);

    await tx.quizAnswer.upsert({
      where: { attemptId_questionId: { attemptId: attempt.id, questionId: question.id } },
      create: {
        attemptId: attempt.id,
        questionId: question.id,
        marksAwarded: input.marksAwarded,
        isCorrect: input.marksAwarded >= Math.ceil(question.marks * 0.6),
        feedback: input.feedback,
      },
      update: {
        marksAwarded: input.marksAwarded,
        isCorrect: input.marksAwarded >= Math.ceil(question.marks * 0.6),
        feedback: input.feedback,
      },
    });

    const [allQuestions, allAnswers] = await Promise.all([
      tx.question.findMany({ where: { quizId: attempt.quizId, revision: attempt.revision }, select: { id: true, marks: true } }),
      tx.quizAnswer.findMany({ where: { attemptId: attempt.id }, select: { questionId: true, marksAwarded: true } }),
    ]);
    const totalMarks = allQuestions.reduce((sum, q) => sum + Math.max(1, q.marks || 1), 0);
    const ansMap = new Map(allAnswers.map(a => [a.questionId, a.marksAwarded ?? 0]));
    const earnedMarks = allQuestions.reduce((sum, q) => sum + (ansMap.get(q.id) ?? 0), 0);
    const score = totalMarks > 0 ? Math.round((100 * earnedMarks) / totalMarks) : 0;
    const passed = score >= attempt.quiz.passPercent;

    const updatedAttempt = await tx.quizAttempt.update({
      where: { id: attempt.id },
      data: {
        earnedMarks,
        totalMarks,
        score,
        passed,
        gradingStatus: 'EVALUATED',
        evaluatedAt: new Date(),
      },
    });

    await tx.notification.create({
      data: { userId: attempt.studentId, message: `Assessment evaluated: ${attempt.quiz.title} (${score}%)` },
    });
    await audit(tx, user, 'assessment.evaluate_answer', `${attempt.id}:${question.id}`);
    await finishPath(attempt.studentId, attempt.quiz.lessonId, tx);
    return updatedAttempt;
  });

  res.json(result);
}));

export async function triggerAutoAssessmentForTextLesson(params: {
  lessonId: string;
  actorId: string;
  actorRole: string;
}) {
  // Content authors can be faculty or administrators. Both roles have already
  // passed the surrounding studio/course-scope authorization checks; preventing
  // faculty here made their successful uploads look as though automation worked
  // while no job was ever queued.
  if (!['ADMIN', 'FACULTY'].includes(params.actorRole)) return null;
  const lesson = await db.lesson.findUnique({
    where: { id: params.lessonId },
    select: { id: true, day: true, title: true, draft: true, live: true, content: true },
  });
  if (!lesson) return null;
  const extracted = extractLessonTextDetails(lesson);
  if (!extracted.ok) return null;

  return enqueueLessonAssessmentJob({
    lessonId: lesson.id,
    contentId: 'lesson:' + lesson.id,
    sourceKind: 'LESSON_TEXT',
    sourceName: `Day ${lesson.day} · ${lesson.title}`,
    sourceHash: extracted.sourceHash,
    triggeredById: params.actorId,
  });
}

export async function triggerAutoAssessmentForUploadedFile(params: {
  lessonId: string;
  contentId: string;
  sourceKind: 'FILE' | 'COURSE_RESOURCE';
  sourceName: string;
  fileBuffer: Buffer;
  actorId: string;
  actorRole: string;
}) {
  if (!['ADMIN', 'FACULTY'].includes(params.actorRole)) return null;
  return enqueueLessonAssessmentJob({
    lessonId: params.lessonId,
    contentId: params.contentId,
    sourceKind: params.sourceKind,
    sourceName: params.sourceName,
    sourceHash: sha256Hex(params.fileBuffer),
    triggeredById: params.actorId,
  });
}

export async function inspectResourceExtraction(name: string, mime: string, buffer: Buffer) {
  return extractMaterialByMime({ name, mime, buffer });
}
