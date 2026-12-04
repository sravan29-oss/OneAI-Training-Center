import type { Prisma } from '@prisma/client';
import { dayLearningPolicySchema, dayMaterialSchema, type MaterialGenerationInput } from '../shared/day-learning.js';
import { courseScope, db, ensure, serializable, type Identity } from './core.js';
import { enqueueDayLearning, getAutoAssessmentConfig } from './assessment-jobs.js';
import { daySourceKind } from './day-learning-sources.js';

export async function courseMaterialInventory(tx: Prisma.TransactionClient, courseId: string) {
  const [resources, teachingFiles] = await Promise.all([
    tx.courseResource.findMany({
      where: { courseId, OR: [{ objectKey: { not: null } }, { teachingFileId: { not: null } }, { kind: 'VIDEO', url: { not: '' } }] },
      orderBy: [{ position: 'asc' }, { createdAt: 'asc' }, { id: 'asc' }],
      select: {
        id: true, title: true, fileName: true, mime: true, kind: true, published: true, learningDay: true, learningModuleId: true,
        teachingFileId: true, contentDigest: true, url: true,
        lesson: { select: { day: true, moduleId: true, dayLearningMaterial: true } },
        teachingFile: { select: { name: true, mime: true, contentDigest: true, published: true,
          lesson: { select: { module: { select: { courseId: true } } } } } },
      },
    }),
    tx.teachingFile.findMany({
      where: { lesson: { module: { courseId } } }, orderBy: [{ position: 'asc' }, { createdAt: 'asc' }, { id: 'asc' }],
      select: { id: true, name: true, title: true, mime: true, published: true, contentDigest: true,
        lesson: { select: { day: true, moduleId: true, dayLearningMaterial: true } } },
    }),
  ]);
  const linkedFiles = new Set(resources.map(resource => resource.teachingFileId));
  return [
    ...resources.filter(resource => !resource.teachingFile || resource.teachingFile.lesson.module.courseId === courseId).map(resource => {
      const placement = dayMaterialSchema.safeParse(resource.lesson?.dayLearningMaterial);
      const nativeLesson = placement.success && placement.data.generationKey ? null : resource.lesson;
      return {
        id: resource.id, kind: 'RESOURCE' as const, name: resource.teachingFile?.name || resource.fileName || resource.title,
        title: resource.title, mime: resource.teachingFile?.mime || resource.mime || resource.kind,
        day: resource.learningDay ?? nativeLesson?.day ?? null, moduleId: resource.learningModuleId ?? nativeLesson?.moduleId ?? null,
        published: resource.published && (resource.teachingFile?.published ?? true),
        fingerprint: resource.teachingFile?.contentDigest ?? resource.contentDigest ?? (resource.url || resource.id),
      };
    }),
    ...teachingFiles.filter(file => !linkedFiles.has(file.id)).map(file => ({
      id: file.id, kind: 'FILE' as const, name: file.name, title: file.title || file.name, mime: file.mime,
      day: file.lesson.day, moduleId: file.lesson.moduleId, published: file.published, fingerprint: file.contentDigest ?? file.id,
    })),
  ];
}

type Material = Awaited<ReturnType<typeof courseMaterialInventory>>[number];
type Group = { key: string; requestedDay: number | null; sources: Material[] };

export async function planCourseMaterialGeneration(
  user: Identity, courseId: string, input: MaterialGenerationInput, automatic = false,
) {
  if (automatic && !(await getAutoAssessmentConfig()).enabled) return [];
  const lessons = await serializable(async tx => {
    await tx.$queryRaw`SELECT id FROM "Course" WHERE id = ${courseId} FOR UPDATE`;
    const course = await tx.course.findFirst({
      where: { id: courseId, archived: false, ...courseScope(user) },
      include: { modules: { orderBy: { position: 'asc' }, include: { lessons: { orderBy: { day: 'asc' } } } } },
    });
    ensure(course, 404, 'Course unavailable.');
    const existing = course.modules.flatMap(module => module.lessons);
    if (automatic && (course.published && !course.dayLearningPolicy || existing.some(lesson => !lesson.dayLearningMaterial))) return [];
    const all = await courseMaterialInventory(tx, courseId);
    ensure(!input.moduleId || course.modules.some(module => module.id === input.moduleId), 400, 'Select a module belonging to this course.');
    if (input.scope === 'DAY') ensure(input.day || input.moduleId, 400, 'Select a target day or module.');
    if (input.scope === 'FILE') ensure(input.sourceId, 400, 'Select an uploaded source.');
    const targetPlans = input.scope === 'DAY' ? existing.flatMap(lesson => {
      if (input.day !== undefined && lesson.day !== input.day || input.moduleId && lesson.moduleId !== input.moduleId) return [];
      const plan = dayMaterialSchema.safeParse(lesson.dayLearningMaterial).data;
      return plan?.generationKey && plan.sources ? [{ day: lesson.day, key: plan.generationKey, sources: plan.sources }] : [];
    }) : [];
    const plannedIds = new Set(targetPlans.flatMap(plan => plan.sources.map(source => source.id)));
    const selected = all.filter(source => input.scope === 'COURSE'
      || input.scope === 'FILE' && source.id === input.sourceId
      || input.scope === 'DAY' && (plannedIds.has(source.id) ||
        (input.day === undefined || source.day === input.day) && (!input.moduleId || source.moduleId === input.moduleId)));
    const fingerprints = new Set<string>();
    const unique = selected.filter(source => {
      if (fingerprints.has(source.fingerprint)) return false;
      fingerprints.add(source.fingerprint);
      return true;
    });
    ensure(unique.length, 422, 'No supported uploaded materials match this selection.');
    const groups = new Map<string, Group>();
    const add = (key: string, requestedDay: number | null, source: Material) => {
      const group = groups.get(key) ?? { key, requestedDay, sources: [] };
      group.sources.push(source);
      groups.set(key, group);
    };
    if (input.scope === 'FILE') {
      const source = unique[0];
      const matching = existing.map(lesson => dayMaterialSchema.safeParse(lesson.dayLearningMaterial)).find(item =>
        item.success && item.data.generationKey && item.data.sources?.length === 1 && item.data.sources[0].id === source.id);
      add(matching?.success && matching.data.generationKey || 'file:' + source.id, source.day, source);
    } else {
      const covered = new Set<string>();
      for (const plan of targetPlans) {
        for (const reference of plan.sources) {
          const source = selected.find(item => item.id === reference.id && item.kind === reference.kind);
          if (source) { add(plan.key, plan.day, source); covered.add(source.id); }
        }
      }
      const remaining = unique.filter(source => !covered.has(source.id));
      const unassigned = remaining.filter(source => !source.day);
      for (const source of remaining.filter(item => item.day)) add(`day:${source.moduleId || 'course'}:${source.day}`, source.day, source);
      const slots = Math.max(1, course.duration - groups.size - existing.filter(lesson => !lesson.dayLearningMaterial).length);
      for (const [index, source] of unassigned.entries()) add('file:' + unassigned[Math.min(index, slots - 1)].id, null, source);
    }
    if (!course.dayLearningPolicy) {
      const defaults = (await getAutoAssessmentConfig(tx)).policy;
      await tx.course.update({ where: { id: courseId }, data: { dayLearningPolicy: dayLearningPolicySchema.parse({
        passPercent: defaults.passPercent, maxAttempts: defaults.maxAttempts,
        timeLimitMinutes: Math.min(120, defaults.timeLimitMinutes), questionCount: Math.max(2, Math.min(25, defaults.mcqCount || 10)),
      }) } });
    }
    const generatedModule = course.modules.find(module => module.lessons.some(lesson =>
      dayMaterialSchema.safeParse(lesson.dayLearningMaterial).data?.generationKey));
    const moduleId = generatedModule?.id ?? (await tx.courseModule.create({ data: {
      courseId, position: Math.max(200, course.modules.at(-1)?.position ?? 0) + 1, title: 'Learning plan from course materials',
    } })).id;
    const usedDays = new Set(existing.map(lesson => lesson.day));
    const saved = [];
    const planned = [...groups.values()].sort((a, b) => (a.requestedDay ?? Infinity) - (b.requestedDay ?? Infinity));
    for (const group of planned) {
      ensure(group.sources.length <= 100, 422, 'Assign the materials to multiple course days before processing this group.');
      const match = existing.find(lesson => dayMaterialSchema.safeParse(lesson.dayLearningMaterial).data?.generationKey === group.key);
      const material = dayMaterialSchema.parse({
        ...(match ? dayMaterialSchema.parse(match.dayLearningMaterial) : {}),
        generationKey: group.key,
        sources: group.sources.map(({ id, kind }) => ({ id, kind })).sort((a, b) => a.id.localeCompare(b.id)),
      });
      if (match) {
        saved.push(await tx.lesson.update({ where: { id: match.id }, data: { dayLearningMaterial: material } }));
        continue;
      }
      let day = group.requestedDay ?? (usedDays.size ? Math.max(...usedDays) + 1 : 1);
      while (usedDays.has(day)) day++;
      ensure(day <= 730, 422, 'No more course day positions are available.');
      usedDays.add(day);
      const title = group.sources.length === 1
        ? group.sources[0].title.replace(/\.[a-z0-9]{2,6}$/i, '').slice(0, 180) || 'Course material'
        : `Day ${group.requestedDay ?? day} learning materials`;
      saved.push(await tx.lesson.create({ data: {
        moduleId, day, title, content: {}, dayLearningMaterial: material, aiGenerated: true,
      } }));
    }
    if (Math.max(...usedDays) > course.duration) {
      await tx.course.update({ where: { id: courseId }, data: { duration: Math.max(...usedDays) } });
    }
    return saved;
  });
  const scheduled = [];
  for (const lesson of lessons) {
    const job = await enqueueDayLearning(lesson.id, user.id, false, { output: input.output, language: input.language, automatic });
    scheduled.push({ id: lesson.id, day: lesson.day, title: lesson.title, jobId: job?.job?.id ?? null, deduplicated: job?.deduplicated ?? false });
  }
  return scheduled;
}

export async function materialGenerationJobs(courseId: string) {
  return db.contentProcessingJob.findMany({
    where: { courseId, sourceKind: daySourceKind },
    orderBy: [{ createdAt: 'desc' }, { id: 'desc' }], take: 150,
    select: {
      id: true, lessonId: true, moduleId: true, sourceHash: true, status: true, progress: true, stageMessage: true,
      errorMessage: true, sourceProgress: true, assessmentId: true, generationResult: true, generationPhases: true, configSnapshot: true,
      lesson: { select: { day: true, title: true, visible: true, dayLearningMaterial: true } },
      assessment: { select: { title: true, isPublished: true, archivedAt: true } },
    },
  }).then(jobs => jobs.filter(job => dayMaterialSchema.safeParse(job.lesson.dayLearningMaterial).data?.generationKey));
}
