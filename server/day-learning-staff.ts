import { Router } from 'express';
import { Prisma } from '@prisma/client';
import { z } from 'zod';
import { dayGenerationPhasesSchema, dayLearningPolicySchema, dayMaterialSchema, lessonGenerationResultSchema, materialGenerationInput, materialGenerationOptions } from '../shared/day-learning.js';
import { actor, audit, courseScope, db, ensure, id, label, roles, route, serializable, studentScope } from './core.js';
import { enqueueDayLearning } from './assessment-jobs.js';
import { daySourceHash, daySourceKind, daySourceSnapshot, selectedDayMaterials } from './day-learning-sources.js';
import { courseMaterialInventory, materialGenerationJobs, planCourseMaterialGeneration } from './course-material-generation.js';
import { videoSource } from '../shared/studio.js';

export const dayLearningStaff = Router();
const staff = roles('FACULTY', 'ADMIN');
const admin = roles('ADMIN');
const latestJobOrder = [{ createdAt: 'desc' }, { id: 'desc' }] as const;

function jobOptions(job: { configSnapshot: unknown }) {
  return materialGenerationOptions.parse((job.configSnapshot as { generation?: unknown })?.generation ?? {});
}

async function dayPublication(
  tx: Prisma.TransactionClient,
  lesson: { id: string; title: string; dayLearningMaterial: unknown },
  policy: z.infer<typeof dayLearningPolicySchema>,
) {
  const material = dayMaterialSchema.parse(lesson.dayLearningMaterial);
  const sources = await daySourceSnapshot(tx, lesson.id, material);
  if (!sources.length) return;
  const sourceHash = daySourceHash(lesson.title, policy, material, sources);
  const jobs = await tx.contentProcessingJob.findMany({
    where: { lessonId: lesson.id, sourceKind: daySourceKind, sourceHash, status: { not: 'CANCELLED' } },
    orderBy: [...latestJobOrder],
    select: {
      status: true, configSnapshot: true, generationResult: true,
      assessment: { select: {
        id: true, status: true, preparedLesson: true, learningObjectives: true, keyConcepts: true, archivedAt: true, revision: true, isPublished: true,
        questions: { select: { revision: true, sourceEvidence: { select: { questionId: true } } } },
      } },
    },
  });
  const job = jobs.find(entry => jobOptions(entry).output !== 'LEARNING');
  const assessment = job?.assessment;
  if (job?.status !== 'READY' || assessment?.status !== 'READY' || assessment.archivedAt) return;
  const questions = assessment.questions.filter(question => question.revision === assessment.revision);
  if (!assessment.isPublished && (questions.length !== policy.questionCount || questions.some(question => !question.sourceEvidence))) return;
  const draft = jobs.find(entry => jobOptions(entry).output !== 'ASSESSMENT' && jobOptions(entry).language === jobOptions(job).language);
  const attached = lessonGenerationResultSchema.safeParse({
    lesson: assessment.preparedLesson, learningObjectives: assessment.learningObjectives, keyConcepts: assessment.keyConcepts,
  });
  const generated = lessonGenerationResultSchema.safeParse(draft?.generationResult);
  const learned = (draft === job && attached.success ? attached.data : generated.data) ?? attached.data;
  if (!learned) return;
  const inputs = material.sources?.length ? await selectedDayMaterials(tx, lesson.id, material) : [];
  if (material.sources?.length && (inputs.length !== material.sources.length || inputs.some(source => !source.published))) return;
  return { assessment, learned, material, inputs };
}

dayLearningStaff.get('/courses/:id/material-generation', staff, route(async (req, res) => {
  const courseId = id.parse(req.params.id);
  const course = await db.course.findFirst({
    where: { id: courseId, archived: false, ...courseScope(actor(res)) },
    select: { id: true, title: true, dayLearningPolicy: true,
      modules: { orderBy: { position: 'asc' }, select: { id: true, title: true, position: true } } },
  });
  ensure(course, 404, 'Course unavailable.');
  const [sources, jobs] = await Promise.all([courseMaterialInventory(db, courseId), materialGenerationJobs(courseId)]);
  const { dayLearningPolicy, ...summary } = course;
  const policy = dayLearningPolicySchema.safeParse(dayLearningPolicy);
  const lessons = policy.success ? await db.lesson.findMany({
    where: { module: { courseId }, dayLearningMaterial: { not: Prisma.AnyNull } },
    select: { id: true, title: true, dayLearningMaterial: true },
  }) : [];
  const ready = policy.success && lessons.length > 0 &&
    (await Promise.all(lessons.map(lesson => dayPublication(db, lesson, policy.data)))).every(Boolean);
  res.json({
    course: summary,
    canPublish: ready,
    sources: sources.map(({ fingerprint, ...source }) => source),
    jobs: jobs.map(({ configSnapshot, lesson, generationPhases, ...job }) => ({
      ...job, day: lesson.day, title: lesson.title, visible: lesson.visible,
      ...jobOptions({ configSnapshot }), phases: dayGenerationPhasesSchema.safeParse(generationPhases).data,
    })),
  });
}));

dayLearningStaff.post('/courses/:id/material-generation', staff, route(async (req, res) => {
  const result = await planCourseMaterialGeneration(actor(res), id.parse(req.params.id), materialGenerationInput.parse(req.body));
  res.status(202).json(result);
}));

dayLearningStaff.post('/material-generation/jobs/:id/retry', staff, route(async (req, res) => {
  const user = actor(res);
  const prior = await db.contentProcessingJob.findFirst({
    where: { id: id.parse(req.params.id), sourceKind: daySourceKind, course: courseScope(user) },
    include: { lesson: { select: { dayLearningMaterial: true } } },
  });
  ensure(prior && dayMaterialSchema.safeParse(prior.lesson.dayLearningMaterial).data?.generationKey, 404, 'Material generation job unavailable.');
  ensure(['FAILED', 'AWAITING_TRANSCRIPT', 'CANCELLED', 'READY'].includes(prior.status), 409, 'This job is still processing.');
  const options = jobOptions(prior);
  const result = await enqueueDayLearning(prior.lessonId, user.id, true, { ...options, resumeFailed: prior.status !== 'READY' });
  ensure(result?.job, 422, 'Add the source materials before retrying.');
  res.status(202).json({ id: result.job.id });
}));

dayLearningStaff.get('/courses/:id/day-learning', staff, route(async (req, res) => {
  const user = actor(res);
  const courseId = id.parse(req.params.id);
  const course = await db.course.findFirst({
    where: { id: courseId, isSystemSeed: false, ...courseScope(user) },
    select: { id: true, duration: true, dayLearningPolicy: true,
      _count: { select: { modules: true } } },
  });
  ensure(course, 404, 'Course unavailable.');
  const lessons = await db.lesson.findMany({
    where: { module: { courseId } },
    orderBy: { day: 'asc' },
    select: {
      id: true, day: true, title: true, visible: true, dayLearningMaterial: true,
      files: { orderBy: { position: 'asc' }, select: { id: true, title: true, name: true, mime: true, published: true } },
      processingJobs: { where: { sourceKind: daySourceKind }, orderBy: [...latestJobOrder], take: 1,
        select: { id: true, status: true, progress: true, errorMessage: true, stageMessage: true, assessmentId: true, generationPhases: true,
          assessment: { select: { isPublished: true, preparedLesson: true } } } },
    },
  });
  const policy = dayLearningPolicySchema.safeParse(course.dayLearningPolicy);
  const days = await Promise.all(lessons.filter(lesson => lesson.dayLearningMaterial).map(async lesson => ({
    ...lesson, canPublish: policy.success && Boolean(await dayPublication(db, lesson, policy.data)),
  })));
  res.json({ ...course, existingLessons: lessons.length, days, canPublish: days.length > 0 && days.every(day => day.canPublish) });
}));

const setupInput = z.object({
  policy: dayLearningPolicySchema,
  days: z.array(z.object({ title: label, material: dayMaterialSchema })).min(1).max(100),
  deferGeneration: z.boolean().default(false),
});

dayLearningStaff.put('/courses/:id/day-learning', staff, route(async (req, res) => {
  const courseId = id.parse(req.params.id);
  const user = actor(res);
  const { policy, days, deferGeneration } = setupInput.parse(req.body);
  for (const { material } of days) {
    const urls = new Set<string>();
    for (const video of material.videos) {
      const parsed = videoSource(video.url);
      ensure(parsed && parsed.type !== 'youtube_playlist', 400, 'Use an individual YouTube video or a supported direct video URL.');
      ensure(!urls.has(video.url), 400, 'Each day can include a video URL only once.');
      urls.add(video.url);
    }
  }
  const lessons = await serializable(async tx => {
    await tx.$queryRaw`SELECT id FROM "Course" WHERE id = ${courseId} FOR UPDATE`;
    const course = await tx.course.findFirst({
      where: { id: courseId, isSystemSeed: false, archived: false, ...courseScope(user) },
      include: { modules: { orderBy: { position: 'asc' }, include: { lessons: { orderBy: { day: 'asc' } } } } },
    });
    ensure(course, 404, 'Course unavailable.');
    const existingLessons = course.modules.flatMap(module => module.lessons);
    ensure(!existingLessons.some(lesson => !lesson.dayLearningMaterial), 409, 'This course already contains individually authored lessons.');
    ensure(!existingLessons.some(lesson => dayMaterialSchema.safeParse(lesson.dayLearningMaterial).data?.generationKey),
      409, 'Manage uploaded material plans in Assessments.');
    ensure(days.length >= existingLessons.length, 409, 'Existing days cannot be removed from setup.');
    ensure(days.length <= course.duration, 400, 'The number of lesson days exceeds the course duration.');
    await tx.course.update({ where: { id: courseId }, data: {
      dayLearningPolicy: policy, strictDays: true, requireAllLessons: true, requireRequiredQuizzes: true,
    } });
    const module = course.modules[0] ?? await tx.courseModule.create({ data: { courseId, position: 1, title: 'Daily lessons' } });
    const saved = [];
    for (const [index, day] of days.entries()) {
      const data = { title: day.title, dayLearningMaterial: day.material };
      const existing = existingLessons.find(lesson => lesson.day === index + 1);
      saved.push(existing
        ? await tx.lesson.update({ where: { id: existing.id }, data })
        : await tx.lesson.create({ data: { ...data, moduleId: module.id, day: index + 1, content: {}, aiGenerated: true } }));
    }
    await audit(tx, user, 'course.day_learning_setup', courseId);
    return saved;
  });
  const jobs: Awaited<ReturnType<typeof enqueueDayLearning>>[] = [];
  if (!deferGeneration) {
    for (const lesson of lessons) jobs.push(await enqueueDayLearning(lesson.id, user.id));
  }
  res.json(lessons.map((lesson, index) => ({ id: lesson.id, day: lesson.day, assessmentJob: jobs[index] })));
}));

dayLearningStaff.post('/courses/:id/day-learning/publish', admin, route(async (req, res) => {
  const user = actor(res);
  const courseId = id.parse(req.params.id);
  await serializable(async tx => {
    await tx.$queryRaw`SELECT id FROM "Course" WHERE id = ${courseId} FOR UPDATE`;
    const course = await tx.course.findFirst({ where: { id: courseId, archived: false, isSystemSeed: false, ...courseScope(user) } });
    ensure(course?.dayLearningPolicy, 404, 'Day-wise course unavailable.');
    const policy = dayLearningPolicySchema.parse(course.dayLearningPolicy);
    const input = z.object({ lessonIds: z.array(id).min(1).max(100).optional() }).parse(req.body ?? {});
    const all = await tx.lesson.findMany({ where: { module: { courseId } }, orderBy: { day: 'asc' } });
    const generated = all.filter(lesson => lesson.dayLearningMaterial);
    const lessons = input.lessonIds ? generated.filter(lesson => input.lessonIds!.includes(lesson.id)) : generated;
    ensure(!input.lessonIds || lessons.length === new Set(input.lessonIds).size, 404, 'Selected day is outside this course.');
    if (input.lessonIds) {
      const lastDay = Math.max(...lessons.map(lesson => lesson.day));
      ensure(!generated.some(day => day.day < lastDay && !day.visible && !input.lessonIds!.includes(day.id)), 409, 'Publish earlier generated days first.');
    }
    ensure(lessons.length, 409, 'Configure at least one day before publishing.');
    for (const lesson of lessons) {
      await tx.$queryRaw`SELECT id FROM "Lesson" WHERE id = ${lesson.id} FOR UPDATE`;
      const plan = await dayPublication(tx, lesson, policy);
      ensure(plan, 409, `Day ${lesson.day} needs published source files, a prepared lesson, and an evidence-validated assessment from its current materials.`);
      const { assessment, learned, material, inputs } = plan;
      if (material.sources?.length) {
        const usesStandalonePrerequisite = await tx.course.count({ where: { prerequisiteCourseId: courseId } });
        if (!usesStandalonePrerequisite && (!course.published || all.every(item => item.dayLearningMaterial) && all.some(item => item.visible))) {
          await tx.courseResource.updateMany({
            where: { courseId, lessonId: null, id: { in: inputs.filter(source => source.kind === 'RESOURCE').map(source => source.id) } },
            data: { lessonId: lesson.id },
          });
        }
      }
      await tx.quiz.updateMany({
        where: { lessonId: lesson.id, generationSource: 'AI_DAY', id: { not: assessment.id }, archivedAt: null },
        data: { archivedAt: new Date(), isPublished: false },
      });
      await tx.quiz.update({ where: { id: assessment.id }, data: {
        isPublished: true, archivedAt: null,
        preparedLesson: { ...learned.lesson, material: {
          description: material.description, objectives: material.objectives, topics: material.topics, minutes: material.minutes,
          videos: material.videos.map(({ url }) => ({ url })),
        } },
        learningObjectives: learned.learningObjectives, keyConcepts: learned.keyConcepts,
      } });
      await tx.lesson.update({
        where: { id: lesson.id },
        data: {
          visible: true, draftState: 'PUBLISHED', publishedAt: lesson.publishedAt ?? new Date(),
          publishedDayLearning: { ...learned, assessmentId: assessment.id, policy, material: { ...material, videos: material.videos.map(({ url }) => ({ url })) } },
        },
      });
    }
    await tx.course.update({ where: { id: courseId }, data: { published: true, status: 'PUBLISHED' } });
    await audit(tx, user, 'course.day_learning_publish', courseId);
  });
  res.status(204).end();
}));

dayLearningStaff.post('/lessons/:id/day-learning/regenerate', staff, route(async (req, res) => {
  const user = actor(res);
  const lesson = await db.lesson.findFirst({
    where: { id: id.parse(req.params.id), module: { course: courseScope(user) } },
    select: { id: true, dayLearningMaterial: true },
  });
  ensure(lesson?.dayLearningMaterial, 404, 'Day lesson unavailable.');
  const result = await enqueueDayLearning(lesson.id, user.id, true);
  ensure(result?.job, 422, 'Add learning materials before starting generation.');
  res.status(202).json({ id: result.job.id });
}));

dayLearningStaff.get('/courses/:id/day-learning/students', staff, route(async (req, res) => {
  const user = actor(res);
  const courseId = id.parse(req.params.id);
  ensure(await db.course.findFirst({ where: { id: courseId, ...courseScope(user) }, select: { id: true } }), 404, 'Course unavailable.');
  const enrollments = await db.enrollment.findMany({
    where: { courseId, revokedAt: null, ...studentScope(user) },
    select: {
      id: true, studentId: true, student: { select: { user: { select: { name: true } } } },
      lessonOverrides: { select: { lessonId: true, reason: true } },
    },
  });
  const ids = enrollments.map(enrollment => enrollment.studentId);
  const lessonScope = { module: { courseId } };
  const [records, progress, attempts] = await Promise.all([
    db.dayLearningRecord.findMany({ where: { studentId: { in: ids }, lesson: lessonScope } }),
    db.lessonProgress.findMany({ where: { studentId: { in: ids }, lesson: lessonScope } }),
    db.quizAttempt.findMany({ where: { studentId: { in: ids }, quiz: { generationSource: 'AI_DAY', lesson: lessonScope } },
      orderBy: { startedAt: 'desc' }, select: { studentId: true, score: true, passed: true, startedAt: true, submittedAt: true, quiz: { select: { lessonId: true } } } }),
  ]);
  res.json(enrollments.map(enrollment => ({
    id: enrollment.id, studentName: enrollment.student.user.name, overrides: enrollment.lessonOverrides,
    learning: records.filter(record => record.studentId === enrollment.studentId),
    progress: progress.filter(record => record.studentId === enrollment.studentId),
    attempts: attempts.filter(attempt => attempt.studentId === enrollment.studentId),
  })));
}));

dayLearningStaff.post('/enrollments/:id/lessons/:lessonId/day-learning/reset', staff, route(async (req, res) => {
  const user = actor(res);
  const { reason } = z.object({ reason: z.string().trim().min(5).max(400) }).parse(req.body);
  await serializable(async tx => {
    const enrollment = await tx.enrollment.findFirst({ where: { id: id.parse(req.params.id), revokedAt: null, ...studentScope(user) } });
    ensure(enrollment, 404, 'Enrollment unavailable.');
    const lesson = await tx.lesson.findFirst({
      where: { id: id.parse(req.params.lessonId), module: { courseId: enrollment.courseId, course: courseScope(user) } },
    });
    ensure(lesson?.dayLearningMaterial, 404, 'Day lesson unavailable.');
    const key = { studentId: enrollment.studentId, lessonId: lesson.id };
    const attemptsResetAt = new Date();
    await tx.dayLearningRecord.upsert({ where: { studentId_lessonId: key }, create: { ...key, attemptsResetAt }, update: { attemptsResetAt } });
    await tx.quizAttempt.updateMany({
      where: { studentId: key.studentId, quiz: { lessonId: key.lessonId, generationSource: 'AI_DAY' }, submittedAt: null },
      data: { submittedAt: attemptsResetAt, score: 0, passed: false },
    });
    await audit(tx, user, 'course.day_attempts_reset', `${enrollment.id}/${lesson.id}: ${reason}`);
  });
  res.status(204).end();
}));
