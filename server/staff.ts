import { Router } from 'express';
import bcrypt from 'bcryptjs';
import { z } from 'zod';
import { actor, audit, body, canReview, courseScope, date, db, email, ensure, id, label, numeric, password, roles, route, serializable, studentScope, userFields, verifyLogin } from './core.js';
import { accessibleLesson, releaseStates } from './course-access.js';
import { assignCourse, assignmentFields } from './enrollment.js';
import { validateReadingPrerequisite } from './course-reading.js';
import { lessonContent } from '../shared/content.js';
import { finishPath } from './studio-access.js';
import { curriculumQuality, difficulties } from '../shared/curriculum-quality.js';
import { assessmentPublishModes, autoAssessmentPolicySchema } from '../shared/assessment.js';
import { readStoredFile, removeFile } from './teaching-storage.js';
import { ensureCourseAssessmentsEnqueued, ensureLessonAssessmentEnqueued, getAutoAssessmentConfig, saveAutoAssessmentConfig } from './assessment-jobs.js';
import { triggerAutoAssessmentForTextLesson } from './assessments.js';

export const staff = Router();
staff.use(verifyLogin, roles('FACULTY', 'ADMIN'));
const admin = roles('ADMIN');
const enrollmentFields = { id: true, courseId: true, studentId: true, facultyId: true, startAt: true, createdAt: true, revokedAt: true } as const;
const lessonFields = { id: true, title: true, day: true } as const;

staff.get('/overview', route(async (_req, res) => {
  const user = actor(res);
  const scope = courseScope(user);
  const enrollmentScope = studentScope(user);
  const courseIds = user.roleName === 'FACULTY'
    ? await db.courseFaculty.findMany({ where: { facultyId: user.id }, select: { courseId: true } })
    : [];
  const assignedStudentLessons = user.roleName === 'FACULTY' ? {
    OR: courseIds.map(({ courseId }) => ({
      lesson: { module: { courseId } },
      student: { enrollments: { some: { courseId, facultyId: user.id, revokedAt: null } } },
    })),
  } : {};
  const [students, courses, lessons, assignments, quizzes, progress, attendance, faculty] = await Promise.all([
    db.enrollment.findMany({ where: enrollmentScope, select: { studentId: true }, distinct: ['studentId'] }),
    db.course.count({ where: scope }),
    db.lesson.count({ where: { module: { course: scope } } }),
    db.assignment.count({ where: { lesson: { module: { course: scope } } } }),
    db.quiz.count({ where: { archivedAt: null, lesson: { module: { course: scope } } } }),
    db.lessonProgress.groupBy({ by: ['lessonId'], where: assignedStudentLessons, _count: true }),
    db.attendance.groupBy({ by: ['status'], where: assignedStudentLessons, _count: true }),
    user.roleName === 'ADMIN' ? db.faculty.count() : Promise.resolve(undefined),
  ]);
  const days = await db.lesson.findMany({ where: { id: { in: progress.map(item => item.lessonId) } }, select: lessonFields });
  res.json({ students: students.length, courses, lessons, assignments, quizzes, faculty, attendance, progress: days.map(day => ({ ...day, count: progress.find(item => item.lessonId === day.id)?._count ?? 0 })).sort((a, b) => a.day - b.day) });
}));

staff.get('/students', route(async (_req, res) => {
  const user = actor(res);
  const enrollments = await db.enrollment.findMany({
    where: user.roleName === 'ADMIN' ? {} : studentScope(user), orderBy: { createdAt: 'desc' },
    select: {
      ...enrollmentFields,
      course: { select: { title: true, published: true, archived: true, status: true, isSystemSeed: true, createdById: true, releaseMode: true, modules: { orderBy: { position: 'asc' }, select: { id: true, title: true, position: true, lessons: { orderBy: { day: 'asc' }, select: { id: true, day: true, title: true } } } } } },
      moduleOverrides: { select: { moduleId: true } },
      lessonOverrides: { select: { lessonId: true, reason: true } },
      faculty: { select: { user: { select: userFields } } },
      student: { select: {
        user: { select: userFields },
        progress: { select: { lessonId: true, completedAt: true } },
        lessonReadings: { select: { lessonId: true, resourceKey: true, title: true, openedAt: true, confirmedAt: true, verificationMethod: true, pagesViewed: true, viewingSeconds: true } },
        attendance: { select: { status: true, lessonId: true } },
        attempts: { where: { submittedAt: { not: null } }, select: { score: true, quiz: { select: { lessonId: true } } } },
      } },
    },
  });
  res.json(enrollments.map(({ student, ...enrollment }) => {
    const ids = new Set(enrollment.course.modules.flatMap(module => module.lessons.map(lesson => lesson.id)));
    const completed = new Map(student.progress.map(item => [item.lessonId, item.completedAt]));
    const readings = new Map<string, typeof student.lessonReadings>();
    for (const reading of student.lessonReadings) {
      if (!ids.has(reading.lessonId)) continue;
      const items = readings.get(reading.lessonId) ?? [];
      items.push(reading);
      readings.set(reading.lessonId, items);
    }
    const attendance = student.attendance.filter(item => ids.has(item.lessonId));
    const present = attendance.filter(item => item.status === 'PRESENT').length;
    const recorded = attendance.filter(item => item.status !== 'EXCUSED').length;
    const attempts = student.attempts.filter(item => ids.has(item.quiz.lessonId));
    const average = attempts.length ? Math.round(attempts.reduce((sum, attempt) => sum + (attempt.score ?? 0), 0) / attempts.length) : null;
    const modules = enrollment.course.modules.map(module => ({
      ...module, lessons: module.lessons.map(lesson => ({ ...lesson, progress: completed.has(lesson.id) ? [true] : [] })),
    }));
    const startAt = enrollment.startAt ?? enrollment.createdAt;
    const states = releaseStates(enrollment.course.releaseMode, startAt, modules, enrollment.moduleOverrides.map(item => item.moduleId));
    const completedCount = [...ids].filter(lesson => completed.has(lesson)).length;
    return {
      ...enrollment, startAt, user: student.user, completed: completedCount,
      progressPercent: ids.size ? Math.round(100 * completedCount / ids.size) : 0,
      attendance: recorded ? Math.round(100 * present / recorded) : null, assessments: attempts.length, average,
      weekProgress: modules.map(({ lessons, ...module }, index) => ({
        ...module,
        access: states[index],
        total: lessons.length,
        completed: lessons.filter(lesson => lesson.progress.length).length,
        lessons: lessons.map(l => ({ id: l.id, day: l.day, title: l.title, completed: l.progress.length > 0,
          completedAt: completed.get(l.id) ?? null, readings: readings.get(l.id) ?? [] })),
      })),
    };
  }));
}));

staff.get('/users', admin, route(async (_req, res) => res.json(await db.user.findMany({ select: userFields, orderBy: { name: 'asc' } }))));
const staffAccountInput = z.object({ name: label, email, password });
function createStaffAccount(roleName: 'FACULTY' | 'ADMIN') {
  return route(async (req, res) => {
    const input = staffAccountInput.parse(req.body);
    const passwordHash = await bcrypt.hash(input.password, 12);
    const created = await db.$transaction(async tx => {
      const user = await tx.user.create({ data: {
        name: input.name, email: input.email, passwordHash, roleName,
        ...(roleName === 'FACULTY' && { faculty: { create: {} } }),
      }, select: userFields });
      await audit(tx, actor(res), roleName.toLowerCase() + '.create', user.id);
      return user;
    });
    res.status(201).json(created);
  });
}
staff.post('/faculty', admin, createStaffAccount('FACULTY'));
staff.post('/admins', admin, createStaffAccount('ADMIN'));
staff.patch('/users/:id', admin, route(async (req, res) => {
  const input = z.object({ active: z.boolean().optional(), roleName: z.enum(['STUDENT', 'FACULTY', 'ADMIN']).optional() }).refine(value => Object.keys(value).length > 0).parse(req.body);
  const user = actor(res);
  ensure(req.params.id !== user.id, 409, 'An administrator cannot change their own access');
  const updated = await serializable(async tx => {
    const existing = await tx.user.findUnique({ where: { id: req.params.id } });
    ensure(existing, 404, 'User unavailable');
    if (input.roleName === 'STUDENT') await tx.student.upsert({ where: { id: existing.id }, create: { id: existing.id }, update: {} });
    if (input.roleName === 'FACULTY') await tx.faculty.upsert({ where: { id: existing.id }, create: { id: existing.id }, update: {} });
    const record = await tx.user.update({ where: { id: existing.id }, data: input, select: userFields });
    await tx.refreshSession.deleteMany({ where: { userId: existing.id } });
    await audit(tx, user, 'user.access', existing.id);
    return record;
  });
  res.json(updated);
}));
staff.post('/courses/:id/faculty', admin, route(async (req, res) => {
  const { facultyId } = z.object({ facultyId: id }).parse(req.body);
  await db.$transaction(async tx => {
    ensure(await tx.user.findFirst({ where: { id: facultyId, roleName: 'FACULTY', active: true } }), 400, 'Select an active faculty account');
    const data = { facultyId, courseId: req.params.id };
    await tx.courseFaculty.upsert({ where: { courseId_facultyId: data }, create: data, update: {} });
    await audit(tx, actor(res), 'course.faculty', req.params.id);
  });
  res.status(204).end();
}));
staff.post('/enrollments', admin, route(async (req, res) => {
  const { studentId, ...input } = assignmentFields.extend({ studentId: id }).parse(req.body);
  const result = await assignCourse(actor(res), { ...input, studentIds: [studentId] });
  res.json(result.enrollments[0]);
}));
staff.post('/enrollments/bulk', admin, route(async (req, res) => {
  const input = assignmentFields.extend({ studentIds: z.array(id).min(1).max(100), facultyId: id.nullable(), startAt: date }).parse(req.body);
  res.json(await assignCourse(actor(res), input));
}));
staff.post('/enrollments/:id/revoke', admin, route(async (req, res) => {
  const enrollmentId = id.parse(req.params.id);
  await serializable(async tx => {
    const enrollment = await tx.enrollment.findUnique({ where: { id: enrollmentId }, select: { revokedAt: true } });
    ensure(enrollment, 404, 'Enrollment unavailable');
    if (enrollment.revokedAt) return;
    await tx.enrollment.update({ where: { id: enrollmentId }, data: { revokedAt: new Date() } });
    await audit(tx, actor(res), 'enrollment.revoke', enrollmentId);
  });
  res.status(204).end();
}));
staff.put('/enrollments/:id/modules/:moduleId/access', route(async (req, res) => {
  const { unlocked } = z.object({ unlocked: z.boolean() }).parse(req.body);
  const user = actor(res);
  await serializable(async tx => {
    const enrollment = await tx.enrollment.findFirst({ where: { id: req.params.id, ...studentScope(user) } });
    ensure(enrollment, 404, 'Enrollment unavailable');
    const module = await tx.courseModule.findFirst({ where: { id: req.params.moduleId, courseId: enrollment.courseId } });
    ensure(module, 404, 'Week unavailable');
    const data = { enrollmentId: enrollment.id, moduleId: module.id };
    const change = unlocked ? await tx.enrollmentModuleOverride.createMany({ data, skipDuplicates: true }) : await tx.enrollmentModuleOverride.deleteMany({ where: data });
    if (change.count) await audit(tx, user, unlocked ? 'enrollment.week_unlock' : 'enrollment.week_restore', enrollment.id + '/' + module.id);
  });
  res.status(204).end();
}));

const courseInput = z.object({
  title: label,
  slug: z.string().regex(/^[a-z0-9]+(?:-[a-z0-9]+)*$/).max(100),
  description: body,
  duration: numeric(1, 730),
  status: z.enum(['DRAFT', 'REVIEW', 'PUBLISHED', 'ARCHIVED']).optional(),
  published: z.boolean().optional(),
  publicVisible: z.boolean().optional(),
  strictDays: z.boolean().optional(),
  archived: z.boolean().optional(),
  enrollmentOpen: z.boolean().optional(),
  category: label.or(z.literal('')).optional(),
  level: label.optional(),
  objectives: body.or(z.literal('')).optional(),
  languages: label.optional(),
  thumbnail: z.string().refine(v => !v || v.startsWith('https://') || v.startsWith('/api/studio/courses/'), 'Use an HTTPS or uploaded thumbnail URL').optional(),
  releaseMode: z.enum(['OPEN', 'SEQUENTIAL', 'DATE_BASED']).optional(),
  prerequisiteCourseId: id.nullable().optional(),
  requireAllLessons: z.boolean().optional(),
  requireRequiredQuizzes: z.boolean().optional(),
  requireAllAssignments: z.boolean().optional(),
  minAttendancePercent: numeric(0, 100).nullable().optional(),
  completionNotes: z.string().max(2000).optional(),
});

const staffCourseInclude = {
  createdBy: { select: { id: true, name: true, email: true } },
  _count: { select: { enrollments: true } },
  modules: { orderBy: { position: 'asc' }, include: { lessons: { orderBy: { day: 'asc' }, select: { id: true, title: true, day: true, visible: true, managed: true, draftState: true, aiGenerated: true } } } },
} as const;

staff.post('/courses', admin, route(async (req, res) => {
  const { published: _ignoredPublished, archived: _ignoredArchived, status: _ignoredStatus, ...data } = courseInput.parse(req.body);
  if (data.thumbnail?.startsWith('/api/studio/courses/')) {
    ensure(false, 422, 'Upload a course thumbnail using the image uploader.');
  }
  const creator = actor(res);
  res.status(201).json(await db.$transaction(async tx => {
    if (data.prerequisiteCourseId) await validateReadingPrerequisite(tx, data.prerequisiteCourseId);
    const course = await tx.course.create({
      data: {
        strictDays: true,
        ...data,
        status: 'DRAFT',
        published: false,
        archived: false,
        isSystemSeed: false,
        createdById: creator.id,
      },
      include: staffCourseInclude,
    });
    await audit(tx, creator, 'course.create', course.id);
    return course;
  }));
}));
staff.patch('/courses/:id', admin, route(async (req, res) => {
  const data = courseInput.partial().parse(req.body);
  const result = await serializable(async tx => {
    const existing = await tx.course.findUnique({ where: { id: req.params.id } });
    ensure(existing, 404, 'Course unavailable');
    ensure(!existing.isSystemSeed, 403, 'Legacy seeded courses cannot be modified or published.');
    if (data.prerequisiteCourseId && data.prerequisiteCourseId !== existing.prerequisiteCourseId) {
      await validateReadingPrerequisite(tx, data.prerequisiteCourseId, existing.id);
    }

    let nextArchived = data.archived ?? existing.archived;
    let nextPublished = data.published ?? existing.published;
    let nextStatus = data.status ?? existing.status;

    if (data.archived === true || data.status === 'ARCHIVED') {
      nextArchived = true;
      nextPublished = false;
      nextStatus = 'ARCHIVED';
    } else if (data.archived === false && existing.archived) {
      nextArchived = false;
      nextPublished = false;
      nextStatus = data.status === 'REVIEW' ? 'REVIEW' : 'DRAFT';
    } else if (data.status === 'REVIEW') {
      ensure(!nextArchived, 409, 'Restore this archived course before submitting it for review.');
      nextPublished = false;
      nextStatus = 'REVIEW';
    } else if (data.status === 'DRAFT' || data.published === false) {
      ensure(!nextArchived, 409, 'Restore this archived course first.');
      nextPublished = false;
      nextStatus = 'DRAFT';
    } else if (data.status === 'PUBLISHED' || data.published === true) {
      ensure(!nextArchived, 409, 'Restore this archived course before publishing it.');
      const nextTitle = (data.title ?? existing.title).trim();
      const nextDesc = (data.description ?? existing.description).trim();
      ensure(nextTitle.length > 0 && nextDesc.length > 0, 400, 'Course title and description are required before publishing.');
      const [publishedLessons, publishedResources] = await Promise.all([
        tx.lesson.count({ where: { module: { courseId: existing.id }, visible: true } }),
        tx.courseResource.count({ where: { courseId: existing.id, published: true } }),
      ]);
      ensure(
        publishedLessons > 0 || publishedResources > 0,
        400,
        'Add and publish at least one lesson or course resource before publishing this course.',
      );
      nextPublished = true;
      nextStatus = 'PUBLISHED';
    }

    if (data.thumbnail?.startsWith('/api/studio/courses/') && data.thumbnail !== existing.thumbnail) {
      delete data.thumbnail;
    }
    const thumbnailChanged = data.thumbnail !== undefined && data.thumbnail !== existing.thumbnail;
    const course = await tx.course.update({
      where: { id: existing.id },
      data: {
        ...data,
        ...(thumbnailChanged ? { thumbnailFileKey: null } : {}),
        archived: nextArchived,
        published: nextPublished,
        status: nextStatus,
      },
      include: staffCourseInclude,
    });
    await audit(tx, actor(res), nextStatus !== existing.status ? 'course.status_' + nextStatus.toLowerCase() : 'course.update', course.id);
    return { course, obsoleteThumbnailKey: thumbnailChanged ? existing.thumbnailFileKey : null, becamePublished: nextPublished && !existing.published };
  });
  if (result.obsoleteThumbnailKey) await removeFile(result.obsoleteThumbnailKey).catch(() => {});
  if (result.becamePublished && process.env.NODE_ENV !== 'test') {
    void ensureCourseAssessmentsEnqueued(result.course.id, actor(res).id).catch(err => {
      console.error(JSON.stringify({ event: 'course_publish_assessment_error', courseId: result.course.id, error: err instanceof Error ? err.message : 'unknown' }));
    });
  }
  res.json(result.course);
}));

const moduleInput = z.object({ title: label, position: numeric(1, 200) });
staff.post('/courses/:id/modules', admin, route(async (req, res) => {
  const data = moduleInput.parse(req.body);
  res.status(201).json(await db.courseModule.create({ data: { ...data, courseId: req.params.id } }));
}));
staff.patch('/modules/:id', admin, route(async (req, res) => {
  res.json(await db.courseModule.update({ where: { id: req.params.id }, data: moduleInput.partial().parse(req.body) }));
}));

const lessonInput = z.object({ title: label, day: numeric(1, 730), content: lessonContent });
staff.post('/modules/:id/lessons', route(async (req, res) => {
  const user = actor(res);
  const module = await db.courseModule.findFirst({ where: { id: req.params.id, course: courseScope(user) } });
  ensure(module, 404, 'Module unavailable');
  const created = await db.lesson.create({ data: { ...lessonInput.parse(req.body), moduleId: module.id } });
  let assessmentJob = await triggerAutoAssessmentForTextLesson({
    lessonId: created.id,
    actorId: user.id,
    actorRole: user.roleName,
  }).catch(err => {
    if (process.env.NODE_ENV !== 'test') {
      console.error(JSON.stringify({ event: 'lesson_create_assessment_error', lessonId: created.id, error: err instanceof Error ? err.message : 'unknown' }));
    }
    return null;
  });
  if (!assessmentJob && process.env.NODE_ENV !== 'test') {
    const fallback = await ensureLessonAssessmentEnqueued(created.id, user.id).catch(() => null);
    if (fallback && 'job' in fallback && fallback.job) assessmentJob = { skipped: false, deduplicated: false, job: fallback.job };
  }
  res.status(201).json({ ...created, assessmentJob });
}));
const lessonEdits = lessonContent.partial().extend({
  introductionTe: lessonContent.shape.introductionTe.nullable(),
  objectivesTe: lessonContent.shape.objectivesTe.nullable(),
  examplesTe: lessonContent.shape.examplesTe.nullable(),
  stepsTe: lessonContent.shape.stepsTe.nullable(),
  demonstrationTe: lessonContent.shape.demonstrationTe.nullable(),
  promptsTe: lessonContent.shape.promptsTe.nullable(),
  exercisesTe: lessonContent.shape.exercisesTe.nullable(),
  assignmentTe: lessonContent.shape.assignmentTe.nullable(),
  summaryTe: lessonContent.shape.summaryTe.nullable(),
  practical: lessonContent.shape.practical.nullable(),
  visual: lessonContent.shape.visual.nullable(),
}).strict();

staff.patch('/lessons/:id', route(async (req, res) => {
  const user = actor(res);
  const lesson = await accessibleLesson(user, req.params.id);
  const { contentEdits, ...data } = lessonInput.partial().extend({ contentEdits: lessonEdits.optional() }).parse(req.body);
  ensure(!contentEdits || !data.content, 400, 'Send either complete content or lesson edits.');
  const updated = await serializable(async tx => {
    if (contentEdits && Object.keys(contentEdits).length) {
      const { content } = await tx.lesson.findUniqueOrThrow({ where: { id: lesson.id }, select: { content: true } });
      const merged = content && typeof content === 'object' && !Array.isArray(content) ? { ...content } : {};
      for (const [key, value] of Object.entries(contentEdits)) {
        if (value === null) delete merged[key];
        else merged[key] = value;
      }
      return tx.lesson.update({ where: { id: lesson.id }, data: { ...data, content: merged } });
    }
    return tx.lesson.update({ where: { id: lesson.id }, data });
  });
  if (data.content || (contentEdits && Object.keys(contentEdits).length)) {
    void triggerAutoAssessmentForTextLesson({ lessonId: lesson.id, actorId: user.id, actorRole: user.roleName }).catch(err => {
      if (process.env.NODE_ENV !== 'test') {
        console.error(JSON.stringify({ event: 'lesson_patch_assessment_error', lessonId: lesson.id, error: err instanceof Error ? err.message : 'unknown' }));
      }
    });
  }
  res.json(updated);
}));

const assignmentInput = z.object({ title: label, instructions: body, instructionsTe: body.nullable().optional(), dueAt: date.nullable(), maxMarks: numeric(1, 1000) });
staff.get('/assignments', route(async (req, res) => {
  const user = actor(res);
  const lessonId = id.optional().parse(req.query.lessonId);
  res.json(await db.assignment.findMany({ where: { lessonId, lesson: { module: { course: courseScope(user) } } }, include: { lesson: { select: lessonFields } }, orderBy: { lesson: { day: 'asc' } } }));
}));
staff.post('/lessons/:id/assignments', route(async (req, res) => {
  const lesson = await accessibleLesson(actor(res), req.params.id);
  res.status(201).json(await db.assignment.create({ data: { ...assignmentInput.parse(req.body), lessonId: lesson.id } }));
}));
staff.patch('/assignments/:id', route(async (req, res) => {
  const data = assignmentInput.partial().parse(req.body);
  res.json(await serializable(async tx => {
    const item = await tx.assignment.findFirst({ where: { id: req.params.id, lesson: { module: { course: courseScope(actor(res)) } } } });
    ensure(item, 404, 'Assignment unavailable');
    if (data.maxMarks !== undefined) ensure(!await tx.assignmentSubmission.count({ where: { assignmentId: item.id, marks: { gt: data.maxMarks } } }), 409, 'A submission already exceeds that maximum');
    return tx.assignment.update({ where: { id: item.id }, data });
  }));
}));

const reviewedSubmission = { assignment: { include: { lesson: { include: { module: true } } } } } as const;
staff.get('/assignments/:id/submissions', route(async (req, res) => {
  const user = actor(res);
  const assignment = await db.assignment.findFirst({ where: { id: req.params.id, lesson: { module: { course: courseScope(user) } } }, include: { lesson: { include: { module: true } } } });
  ensure(assignment, 404, 'Assignment unavailable');
  const students = await db.enrollment.findMany({ where: { courseId: assignment.lesson.module.courseId, ...studentScope(user) }, select: { student: { select: { user: { select: userFields }, submissions: { where: { assignmentId: assignment.id }, select: { id: true, answer: true, marks: true, feedback: true, submittedAt: true, fileName: true } } } } } });
  res.json(students.map(({ student }) => ({ user: student.user, submission: student.submissions[0] ?? null })));
}));
staff.get('/submissions/:id/file', route(async (req, res) => {
  const user = actor(res);
  const submission = await db.assignmentSubmission.findUnique({ where: { id: req.params.id }, include: reviewedSubmission });
  ensure(submission && submission.fileName && (submission.fileData || submission.fileObjectKey), 404, 'Attachment unavailable');
  await canReview(user, submission.studentId, submission.assignment.lesson.module.courseId);
  const bytes = submission.fileObjectKey ? await readStoredFile(submission.fileObjectKey) : Buffer.from(submission.fileData!);
  ensure(bytes, 404, 'Attachment unavailable');
  res.attachment(submission.fileName).type(submission.fileType ?? 'application/octet-stream').send(bytes);
}));
staff.patch('/submissions/:id', route(async (req, res) => {
  const user = actor(res);
  const data = z.object({ marks: numeric(0, 1000), feedback: body }).parse(req.body);
  const result = await serializable(async tx => {
    const submission = await tx.assignmentSubmission.findUnique({ where: { id: req.params.id }, include: reviewedSubmission });
    ensure(submission, 404, 'Submission unavailable');
    await canReview(user, submission.studentId, submission.assignment.lesson.module.courseId);
    ensure(data.marks <= submission.assignment.maxMarks, 400, 'Marks exceed the assignment maximum');
    const record = await tx.assignmentSubmission.update({ where: { id: submission.id }, data: { ...data, gradedAt: new Date() }, select: { id: true, marks: true, feedback: true, gradedAt: true } });
    await tx.notification.create({ data: { userId: submission.studentId, message: 'Feedback is available for ' + submission.assignment.title } });
    await finishPath(submission.studentId, submission.assignment.lessonId, tx);
    return record;
  });
  res.json(result);
}));

const quizInput = z.object({
  title: label, durationSeconds: numeric(30, 14400), passPercent: numeric(1, 100), maxAttempts: numeric(1, 20), required: z.boolean(),
  questions: z.array(z.object({ text: body, explanation: body, difficulty: z.enum(difficulties).default('FOUNDATION'), options: z.array(label).min(2).max(8), correct: numeric(0, 7) }).refine(q => q.correct < q.options.length && new Set(q.options).size === q.options.length)).min(2).max(100),
});
const quizInclude = { lesson: { select: lessonFields }, _count: { select: { attempts: true } }, questions: { orderBy: { position: 'asc' }, include: { options: { orderBy: { position: 'asc' } } } } } as const;
function quizQuestions(questions: z.infer<typeof quizInput>['questions'], revision = 1) {
  return questions.map((question, index) => ({ text: question.text, explanation: question.explanation, difficulty: question.difficulty, revision, position: index + 1, options: { create: question.options.map((text, option) => ({ text, position: option + 1, correct: option === question.correct })) } }));
}
staff.get('/quizzes', route(async (req, res) => {
  const lessonId = id.optional().parse(req.query.lessonId);
  const quizzes = await db.quiz.findMany({ where: { lessonId, archivedAt: null, lesson: { module: { course: courseScope(actor(res)) } } }, include: quizInclude, orderBy: { lesson: { day: 'asc' } } });
  res.json(quizzes.map(quiz => ({ ...quiz, questions: quiz.questions.filter(question => question.revision === quiz.revision) })));
}));
staff.post('/lessons/:id/quizzes', route(async (req, res) => {
  const lesson = await accessibleLesson(actor(res), req.params.id);
  const { questions, ...data } = quizInput.parse(req.body);
  res.status(201).json(await db.quiz.create({
    data: {
      ...data,
      lessonId: lesson.id,
      moduleId: lesson.moduleId,
      courseId: lesson.module.courseId,
      generationSource: 'MANUAL',
      status: 'READY',
      isPublished: true,
      totalMarks: questions.length,
      questions: { create: quizQuestions(questions) },
    },
  }));
}));
staff.patch('/quizzes/:id', route(async (req, res) => {
  const { questions, ...data } = quizInput.partial().parse(req.body);
  res.json(await serializable(async tx => {
    const quiz = await tx.quiz.findFirst({ where: { id: req.params.id, lesson: { module: { course: courseScope(actor(res)) } } }, include: { _count: { select: { attempts: true } } } });
    ensure(quiz, 404, 'Quiz unavailable');
    ensure(!quiz._count.attempts || (data.passPercent === undefined && data.durationSeconds === undefined), 409, 'Scoring and duration are locked once attempts exist');
    if (!questions) return tx.quiz.update({ where: { id: quiz.id }, data });
    if (quiz.generationSource === 'AI_DAY') {
      const verified = await tx.questionSourceEvidence.count({ where: { question: { quizId: quiz.id, revision: quiz.revision } } });
      ensure(!verified, 409, 'Regenerate the assessment to change its evidence-validated questions.');
    }
    const revision = quiz.revision + 1;
    if (!quiz._count.attempts) await tx.question.deleteMany({ where: { quizId: quiz.id } });
    return tx.quiz.update({ where: { id: quiz.id }, data: { ...data, revision, questions: { create: quizQuestions(questions, revision) } } });
  }));
}));

staff.get('/curriculum-quality', route(async (_req, res) => {
  const courses = await db.course.findMany({
    where: courseScope(actor(res)),
    select: { id: true, title: true, modules: {
      orderBy: { position: 'asc' },
      select: { position: true, title: true, lessons: {
        orderBy: { day: 'asc' },
        select: {
          id: true, day: true, title: true, content: true,
          assignments: { select: { instructions: true, instructionsTe: true } },
          quizzes: { select: { revision: true, questions: { include: { options: true } } } },
        },
      } },
    } },
  });
  res.json(courses.map(course => {
    const lessons = course.modules.flatMap(module => module.lessons.map(lesson => ({
      ...lesson, week: module.position, quizzes: lesson.quizzes.map(quiz => ({ questions: quiz.questions.filter(question => question.revision === quiz.revision) })),
    })));
    const checks = curriculumQuality(lessons);
    return { id: course.id, title: course.title, lessons: lessons.map((lesson, i) => ({
      id: lesson.id, day: lesson.day, week: lesson.week, title: lesson.title,
      assignments: lesson.assignments.length, quizzes: lesson.quizzes.length,
      questions: lesson.quizzes.reduce((sum, quiz) => sum + quiz.questions.length, 0), ...checks[i],
    })) };
  }));
}));

staff.get('/attendance/:lessonId', route(async (req, res) => {
  const user = actor(res);
  const lesson = await accessibleLesson(user, req.params.lessonId);
  const students = await db.enrollment.findMany({ where: { courseId: lesson.module.courseId, ...studentScope(user) }, select: { student: { select: { user: { select: userFields }, attendance: { where: { lessonId: lesson.id } } } } } });
  res.json(students.map(({ student }) => ({ user: student.user, status: student.attendance[0]?.status ?? null })));
}));
staff.put('/attendance/:lessonId/:studentId', route(async (req, res) => {
  const user = actor(res);
  const lesson = await accessibleLesson(user, req.params.lessonId);
  const { status } = z.object({ status: z.enum(['PRESENT', 'ABSENT', 'EXCUSED']) }).parse(req.body);
  const { studentId } = req.params;
  ensure(await db.enrollment.findFirst({ where: { studentId, courseId: lesson.module.courseId, ...studentScope(user) } }), 404, 'Enrollment unavailable');
  const key = { studentId, lessonId: lesson.id };
  res.json(await db.attendance.upsert({ where: { studentId_lessonId: key }, create: { ...key, status }, update: { status } }));
}));

staff.post('/announcements', route(async (req, res) => {
  const user = actor(res);
  const data = z.object({ title: label, body, courseId: id.nullable() }).parse(req.body);
  if (data.courseId) ensure(await db.course.findFirst({ where: { id: data.courseId, ...courseScope(user) } }), 404, 'Course unavailable');
  else ensure(user.roleName === 'ADMIN', 403, 'Choose an assigned course');
  const item = await db.$transaction(async tx => {
    const announcement = await tx.announcement.create({ data: { ...data, authorId: user.id } });
    const users = await tx.user.findMany({ where: { active: true, ...(data.courseId && { student: { enrollments: { some: { courseId: data.courseId, revokedAt: null } } } }) }, select: { id: true } });
    await tx.notification.createMany({ data: users.map(recipient => ({ userId: recipient.id, message: data.title })) });
    return announcement;
  });
  res.status(201).json(item);
}));
staff.get('/certificates', admin, route(async (_req, res) => {
  res.json(await db.certificate.findMany({ orderBy: { issuedAt: 'desc' } }));
}));
staff.patch('/certificates/:id', admin, route(async (req, res) => {
  const { revoked } = z.object({ revoked: z.boolean() }).parse(req.body);
  res.json(await db.$transaction(async tx => {
    const certificate = await tx.certificate.update({ where: { id: req.params.id }, data: { revokedAt: revoked ? new Date() : null } });
    await audit(tx, actor(res), revoked ? 'certificate.revoke' : 'certificate.restore', certificate.id);
    return certificate;
  }));
}));
staff.get('/settings', admin, route(async (_req, res) => {
  res.json(await db.setting.findMany({ orderBy: { key: 'asc' } }));
}));
staff.put('/settings/certificateAttendancePercent', admin, route(async (req, res) => {
  const value = String(z.object({ value: numeric(0, 100) }).parse(req.body).value);
  const key = 'certificateAttendancePercent';
  res.json(await db.$transaction(async tx => {
    const setting = await tx.setting.upsert({ where: { key }, create: { key, value }, update: { value } });
    await audit(tx, actor(res), 'settings.update', key);
    return setting;
  }));
}));
staff.get('/settings/auto-assessment', admin, route(async (_req, res) => {
  res.json(await getAutoAssessmentConfig());
}));
staff.put('/settings/auto-assessment', admin, route(async (req, res) => {
  const input = z.object({
    enabled: z.boolean().optional(),
    publishMode: z.enum(assessmentPublishModes).optional(),
    policy: autoAssessmentPolicySchema.partial().optional(),
  }).parse(req.body);
  res.json(await saveAutoAssessmentConfig(actor(res).id, input));
}));
staff.get('/contacts', admin, route(async (_req, res) => res.json(await db.contactMessage.findMany({ orderBy: { createdAt: 'desc' }, take: 100 }))));
staff.get('/audit', admin, route(async (_req, res) => res.json(await db.auditLog.findMany({ orderBy: { createdAt: 'desc' }, take: 100, include: { actor: { select: { name: true } } } }))));
