import { z } from 'zod';
import { date, ensure, id, serializable, type Identity } from './core.js';

export const assignmentFields = z.object({ courseId: id, facultyId: id.nullable().optional(), startAt: date.optional() });

export async function assignCourse(actor: Identity, input: z.infer<typeof assignmentFields> & { studentIds: string[] }) {
  const { courseId, facultyId, startAt } = input;
  const studentIds = [...new Set(input.studentIds)];
  return serializable(async tx => {
    const course = await tx.course.findUnique({ where: { id: courseId }, select: { id: true, archived: true, isSystemSeed: true } });
    ensure(course && !course.archived && !course.isSystemSeed, 404, 'Course unavailable');
    const eligible = await tx.user.count({ where: { id: { in: studentIds }, roleName: 'STUDENT', active: true, student: { isNot: null } } });
    ensure(eligible === studentIds.length, 400, 'Every selected account must be an active student');
    if (facultyId) {
      ensure(await tx.user.findFirst({ where: { id: facultyId, roleName: 'FACULTY', active: true, faculty: { isNot: null } }, select: { id: true } }), 400, 'Select an active faculty account');
      await tx.courseFaculty.createMany({ data: { courseId, facultyId }, skipDuplicates: true });
    }
    const where = { courseId, studentId: { in: studentIds } };
    const previous = await tx.enrollment.findMany({ where });
    const known = new Set(previous.map(item => item.studentId));
    const added = studentIds.filter(studentId => !known.has(studentId));
    const changed = previous.filter(item =>
      item.revokedAt !== null
      || (facultyId !== undefined && item.facultyId !== facultyId)
      || (startAt !== undefined && item.startAt?.getTime() !== startAt.getTime()));
    if (added.length) await tx.enrollment.createMany({ data: added.map(studentId => ({ courseId, studentId, facultyId, startAt })), skipDuplicates: true });
    if (changed.length) await tx.enrollment.updateMany({ where: { id: { in: changed.map(item => item.id) } }, data: { facultyId, startAt, revokedAt: null } });
    const enrollments = await tx.enrollment.findMany({ where });
    const affected = new Set([...added, ...changed.map(item => item.studentId)]);
    if (affected.size) await tx.auditLog.createMany({ data: enrollments.filter(item => affected.has(item.studentId)).map(item => ({
      actorId: actor.id, target: item.id, action: 'enrollment.assign_full',
    })) });
    return { enrollments, created: added.length, updated: changed.length, unchanged: studentIds.length - affected.size };
  });
}
