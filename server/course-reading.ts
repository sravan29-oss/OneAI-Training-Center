import type { Prisma } from '@prisma/client';
import { db, ensure } from './core.js';

export const coursePdfFilter = {
  lessonId: null,
  published: true,
  mime: 'application/pdf',
  objectKey: { not: null },
} satisfies Prisma.CourseResourceWhereInput;

export const readingRequiredMessage = 'Finish the published course PDFs in My courses to unlock this assessment.';

export async function unfinishedCourseReading(studentId: string, courseId?: string, client: Prisma.TransactionClient = db) {
  const enrollments = await client.enrollment.findMany({
    where: { studentId, courseId, revokedAt: null, readingCompletedAt: null, course: { resources: { some: coursePdfFilter } } },
    select: { courseId: true },
  });
  return new Set(enrollments.map(enrollment => enrollment.courseId));
}

export async function requireCourseReading(studentId: string, courseId: string, client: Prisma.TransactionClient) {
  const required = await unfinishedCourseReading(studentId, courseId, client);
  ensure(!required.has(courseId), 423, readingRequiredMessage);
}

export async function validateReadingPrerequisite(tx: Prisma.TransactionClient, prerequisiteId: string, courseId?: string) {
  const prerequisite = await tx.course.findFirst({
    where: { id: prerequisiteId, published: true, archived: false, isSystemSeed: false, resources: { some: coursePdfFilter } },
    select: { id: true, prerequisiteCourseId: true },
  });
  ensure(prerequisite, 400, 'Choose a published prerequisite course with a published course PDF.');
  const seen = new Set(courseId ? [courseId] : []);
  let next: typeof prerequisite | null = prerequisite;
  while (next) {
    ensure(!seen.has(next.id), 400, 'Course prerequisites cannot form a loop.');
    seen.add(next.id);
    next = next.prerequisiteCourseId
      ? await tx.course.findUnique({ where: { id: next.prerequisiteCourseId }, select: { id: true, prerequisiteCourseId: true } })
      : null;
  }
}
