import type { Prisma } from '@prisma/client';
import { isReadingFile, isReadingSection } from '../shared/studio.js';
import { accessibleLesson } from './course-access.js';
import { ensure, type Identity } from './core.js';
import { finishLegacyReading, finishPath, pathState } from './studio-access.js';
import { dayMaterialSchema, publishedDayLearningSchema } from '../shared/day-learning.js';
import { dayStudentFiles } from './day-learning-access.js';

const fileFields = { id: true, title: true, name: true, mime: true, pageCount: true } as const;
function readingFiles(tx: Prisma.TransactionClient, lessonId: string, ids?: string[]) {
  return tx.teachingFile.findMany({
    where: { lessonId, published: true, ...(ids && { id: { in: ids } }) }, select: fileFields,
  }).then(files => files.filter(file => isReadingFile(file.mime)));
}

export async function recordReadingView(tx: Prisma.TransactionClient, user: Identity, lessonId: string, input: { fileId: string; page?: number; seconds?: number }) {
  const lesson = await accessibleLesson(user, lessonId, tx);
  const publishedMaterial = publishedDayLearningSchema.safeParse(lesson.publishedDayLearning).data?.material;
  const [file] = lesson.dayLearningMaterial
    ? (await dayStudentFiles(tx, lesson.id, publishedMaterial ?? dayMaterialSchema.parse(lesson.dayLearningMaterial))).filter(item => item.id === input.fileId && isReadingFile(item.mime))
    : await readingFiles(tx, lesson.id, [input.fileId]);
  ensure(file, 404, 'Lesson resource unavailable');
  if (lesson.managed && !lesson.dayLearningMaterial) {
    const { steps } = await pathState(user.id, lesson.id, tx);
    ensure(steps.some(step => !step.locked && isReadingSection(step.kind, true) && step.files.some(item => item.visible && item.fileId === file.id)), 423, 'This resource is locked');
  }
  ensure(!file.pageCount || !input.page || input.page <= file.pageCount, 400, 'Page is outside this PDF.');
  const key = { studentId: user.id, lessonId: lesson.id, resourceKey: file.id };
  const existing = await tx.lessonReading.findUnique({ where: { studentId_lessonId_resourceKey: key } });
  const openedAt = existing?.openedAt ?? new Date();
  const pagesViewed = [...new Set([...(existing?.pagesViewed ?? []), ...(input.page && file.mime === 'application/pdf' ? [input.page] : [])])].sort((a, b) => a - b);
  const viewingSeconds = Math.max(existing?.viewingSeconds ?? 0, input.seconds ?? 0);
  const data = { title: file.title || file.name, openedAt, pagesViewed, viewingSeconds };
  await tx.lessonReading.upsert({ where: { studentId_lessonId_resourceKey: key }, create: { ...key, ...data }, update: data });
}

export async function confirmLessonReading(tx: Prisma.TransactionClient, user: Identity, lessonId: string, sectionId?: string) {
  const lesson = await accessibleLesson(user, lessonId, tx);
  const key = { studentId: user.id, lessonId: lesson.id };
  const state = lesson.managed ? await pathState(user.id, lesson.id, tx) : null;
  const step = state?.steps.find(item => item.id === sectionId);
  if (state) ensure(step && !step.locked, 423, step?.reason || 'This reading section is unavailable');
  else ensure(!sectionId, 400, 'This lesson has no reading sections');
  const files = await readingFiles(tx, lesson.id, step?.files.filter(file => file.visible).map(file => file.fileId));
  ensure(step ? isReadingSection(step.kind, files.length > 0) : files.length > 0, 400, 'No reading material is available for this lesson');
  const resources = files.length
    ? files.map(file => ({ resourceKey: file.id, title: file.title || file.name }))
    : [{ resourceKey: 'section:' + step!.id, title: step!.title }];
  const time = new Date();
  await tx.lessonReading.createMany({ data: resources.map(resource => ({ ...key, ...resource })), skipDuplicates: true });
  await tx.lessonReading.updateMany({
    where: { ...key, resourceKey: { in: resources.map(resource => resource.resourceKey) }, confirmedAt: null },
    data: { confirmedAt: time, verificationMethod: 'SELF_CONFIRMATION' },
  });
  let remaining: string | undefined;
  if (step) {
    const progress = { ...key, sectionKey: step.id };
    await tx.sectionProgress.upsert({
      where: { studentId_lessonId_sectionKey: progress }, create: { ...progress, completed: true, completedAt: time },
      update: { completed: true },
    });
    remaining = (await finishPath(user.id, lesson.id, tx)).waiting || undefined;
  } else {
    remaining = await finishLegacyReading(user.id, lesson.id, tx);
  }
  const progress = await tx.lessonProgress.findUnique({ where: { studentId_lessonId: key }, select: { completedAt: true } });
  return { completedAt: progress?.completedAt ?? null, remaining };
}

export async function requireLegacyReading(tx: Prisma.TransactionClient, studentId: string, lessonId: string) {
  const progress = await tx.lessonProgress.findUnique({ where: { studentId_lessonId: { studentId, lessonId } } });
  if (progress) return;
  const files = await readingFiles(tx, lessonId);
  ensure(!files.length, 423, 'Open Resources and confirm your reading before finishing this lesson.');
}
