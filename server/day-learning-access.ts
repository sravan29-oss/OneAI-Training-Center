import type { Prisma } from '@prisma/client';
import { dayLearningPolicySchema, dayMaterialSchema, type DayMaterial } from '../shared/day-learning.js';
import { db, ensure } from './core.js';
import { daySourceHash, daySourceSnapshot, dayVideoId, selectedDayMaterials } from './day-learning-sources.js';

export async function dayStudentFiles(tx: Prisma.TransactionClient, lessonId: string, material: DayMaterial) {
  const selected = material.sources?.length ? await selectedDayMaterials(tx, lessonId, material) : [];
  const attached = material.sources?.length ? [] : await tx.teachingFile.findMany({
    where: { lessonId, published: true }, orderBy: [{ position: 'asc' }, { id: 'asc' }],
  });
  const unique = new Map<string, {
    id: string; kind: 'RESOURCE' | 'FILE'; title: string; name: string; description: string;
    mime: string; bytes: number; downloadable: boolean; url: string; pageCount: number | null;
  }>();
  const files = [...selected, ...attached.map(file => ({ ...file, kind: 'FILE' as const, url: '' }))];
  for (const file of files) {
    const key = file.contentDigest ?? file.id;
    if (!file.published || unique.has(key)) continue;
    const { id, kind, title, name, description, mime, bytes, downloadable, url, pageCount } = file;
    unique.set(key, { id, kind, title, name, description, mime, bytes, downloadable, url, pageCount });
  }
  return [...unique.values()];
}

export async function currentDayAssessmentHash(lessonId: string, tx: Prisma.TransactionClient = db) {
  const lesson = await tx.lesson.findUniqueOrThrow({ where: { id: lessonId },
    select: { title: true, dayLearningMaterial: true, module: { select: { course: { select: { dayLearningPolicy: true } } } } },
  });
  if (!lesson.dayLearningMaterial) return null;
  const policy = dayLearningPolicySchema.parse(lesson.module.course.dayLearningPolicy);
  const material = dayMaterialSchema.parse(lesson.dayLearningMaterial);
  return daySourceHash(lesson.title, policy, material, await daySourceSnapshot(tx, lessonId, material));
}

export async function requireDayLearningFinished(studentId: string, lessonId: string, tx: Prisma.TransactionClient = db) {
  const lesson = await tx.lesson.findUniqueOrThrow({ where: { id: lessonId }, select: { dayLearningMaterial: true } });
  if (!lesson.dayLearningMaterial) return;
  const record = await tx.dayLearningRecord.findUnique({ where: { studentId_lessonId: { studentId, lessonId } } });
  ensure(record?.finishedAt, 423, 'Finish learning before opening the day assessment.');
  return record;
}

export async function dayLearningState(studentId: string, lessonId: string, tx: Prisma.TransactionClient = db) {
  const lesson = await tx.lesson.findUniqueOrThrow({
    where: { id: lessonId },
    select: {
      dayLearningMaterial: true,
      module: { select: { course: { select: { dayLearningPolicy: true } } } },
    },
  });
  const policy = dayLearningPolicySchema.parse(lesson.module.course.dayLearningPolicy);
  const material = dayMaterialSchema.parse(lesson.dayLearningMaterial);
  const where = { studentId, lessonId };
  const [record, readings, videoProgress, files] = await Promise.all([
    tx.dayLearningRecord.findUnique({ where: { studentId_lessonId: where } }),
    tx.lessonReading.findMany({ where }),
    tx.videoProgress.findMany({ where }),
    dayStudentFiles(tx, lessonId, material),
  ]);
  const pdfs = files.filter(file => file.mime === 'application/pdf').map(file => {
    const required = Math.min(policy.pdfMinPages, file.pageCount ?? policy.pdfMinPages);
    const viewed = readings.find(row => row.resourceKey === file.id)?.pagesViewed.filter(page => !file.pageCount || page <= file.pageCount).length ?? 0;
    return { id: file.id, title: file.title || file.name, required, viewed };
  });
  const videos = [
    ...files.filter(file => file.mime.startsWith('video/') || file.url).map(file => ({ id: file.id, title: file.title || file.name, url: file.url, fileId: file.url ? '' : file.id })),
    ...material.videos.map(({ url }, index) => ({ id: dayVideoId(url), title: `Video ${index + 1}`, url, fileId: '' })),
  ].map(video => {
    const progress = videoProgress.find(item => item.sectionKey === video.id);
    const percent = progress?.durationSeconds ? Math.min(100, Math.floor(progress.watchedSeconds * 100 / progress.durationSeconds)) : 0;
    return { ...video, percent, watchedSeconds: progress?.watchedSeconds ?? 0, required: policy.videoMinPercent };
  });
  return {
    policy, record, pdfs, videos, files: files.filter(file => !file.url),
    materialsReady: pdfs.every(pdf => pdf.viewed >= pdf.required) && videos.every(video => video.percent >= video.required),
  };
}

export function countDayLearningAttempts(studentId: string, lessonId: string, resetAt: Date | null, tx: Prisma.TransactionClient = db) {
  return tx.quizAttempt.count({
    where: {
      studentId, quiz: { lessonId, generationSource: 'AI_DAY' },
      ...(resetAt && { startedAt: { gte: resetAt } }),
    },
  });
}
