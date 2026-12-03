import type { CourseReleaseMode, Prisma } from '@prisma/client';
import { dayMaterialSchema } from '../shared/day-learning.js';
import { courseScope, db, ensure, studentCourseScope, type Identity } from './core.js';

export const moduleOrder = { position: 'asc' } as const;
export const lessonOrder = { day: 'asc' } as const;
export const lessonSummary = {
  id: true,
  day: true,
  title: true,
  visible: true,
  managed: true,
  draftState: true,
  aiGenerated: true,
  _count: {
    select: {
      assignments: true,
      quizzes: { where: { isPublished: true, status: 'READY', archivedAt: null } },
      files: true,
    },
  },
} as const;

export function releaseStates(
  mode: CourseReleaseMode,
  startAt: Date,
  modules: { id: string; position: number; lessons: { progress: unknown[] }[] }[],
  overrides: Iterable<string>,
  now = Date.now(),
) {
  const forced = new Set(overrides);
  let earlierComplete = true;
  return modules.map((module, index) => {
    const overridden = forced.has(module.id);
    const first = index === 0;
    const unlockAt = !first && mode === 'DATE_BASED'
      ? new Date(startAt.getTime() + index * 7 * 86400000)
      : null;
    const locked = !first && !overridden && (mode === 'SEQUENTIAL'
      ? !earlierComplete
      : !!unlockAt && unlockAt.getTime() > now);
    earlierComplete &&= module.lessons.every(lesson => lesson.progress.length > 0);
    return {
      locked,
      unlockAt,
      overridden,
      condition: locked && mode === 'SEQUENTIAL'
        ? 'Complete all lessons in earlier weeks.'
        : locked && unlockAt
          ? 'Opens on ' + unlockAt.toISOString().slice(0, 10) + '.'
          : null,
    };
  });
}

export async function studentCourses(studentId: string, courseId?: string, client: Prisma.TransactionClient = db) {
  const own = { studentId };
  const records = await client.enrollment.findMany({
    where: { studentId, courseId, revokedAt: null, course: studentCourseScope(studentId) },
    orderBy: { createdAt: 'asc' },
    include: {
      faculty: { select: { user: { select: { name: true } } } },
      moduleOverrides: { select: { moduleId: true } },
      lessonOverrides: { select: { lessonId: true } },
      course: {
        include: {
          modules: {
            orderBy: moduleOrder,
            include: {
              lessons: {
                where: { visible: true },
                orderBy: lessonOrder,
                select: {
                  ...lessonSummary,
                  dayLearningMaterial: true,
                  progress: { where: own },
                  bookmarks: { where: own },
                  prerequisites: {
                    select: {
                      prerequisiteLessonId: true,
                      requireCompletion: true,
                      minQuizScore: true,
                      requireAssignmentApproval: true,
                      prerequisiteLesson: { select: { id: true, day: true, title: true } },
                    },
                  },
                },
              },
            },
          },
        },
      },
    },
  });

  const allPrereqIds = [...new Set(records.flatMap(r => r.course.modules.flatMap(m => m.lessons.flatMap(l => l.prerequisites.map(p => p.prerequisiteLessonId)))))];
  const [quizScores, gradedSubmissions] = allPrereqIds.length
    ? await Promise.all([
        client.quizAttempt.findMany({
          where: { studentId, submittedAt: { not: null }, quiz: { lessonId: { in: allPrereqIds } } },
          select: { score: true, quiz: { select: { lessonId: true } } },
        }),
        client.assignmentSubmission.findMany({
          where: { studentId, gradedAt: { not: null }, assignment: { lessonId: { in: allPrereqIds } } },
          select: { assignment: { select: { lessonId: true } } },
        }),
      ])
    : [[], []];

  const bestScoreByLesson = new Map<string, number>();
  for (const a of quizScores) {
    const prev = bestScoreByLesson.get(a.quiz.lessonId) ?? -1;
    if ((a.score ?? 0) > prev) bestScoreByLesson.set(a.quiz.lessonId, a.score ?? 0);
  }
  const approvedLessonIds = new Set(gradedSubmissions.map(s => s.assignment.lessonId));

  return records.map(({ id, course: { thumbnailFileKey: _storageKey, ...course }, startAt, createdAt, faculty, moduleOverrides, lessonOverrides }) => {
    const start = startAt ?? createdAt;
    const dayOnly = Boolean(course.dayLearningPolicy) && course.modules.every(module => module.lessons.every(lesson => lesson.dayLearningMaterial));
    const states = releaseStates(dayOnly ? 'OPEN' : course.releaseMode, start, course.modules,
      dayOnly ? [] : moduleOverrides.map(item => item.moduleId));
    const lessonForced = new Set(lessonOverrides.map(item => item.lessonId));
    const completedSet = new Set(course.modules.flatMap(m => m.lessons.filter(l => l.progress.length > 0).map(l => l.id)));
    let previous = '';

    return {
      ...course,
      enrollment: { id, status: 'ACTIVE' as const, startAt: start, enrolledAt: createdAt, facultyName: faculty?.user.name ?? null },
      modules: course.modules.map((module, index) => ({
        ...module,
        position: module.lessons.some(lesson => dayMaterialSchema.safeParse(lesson.dayLearningMaterial).data?.generationKey)
          ? index + 1 : module.position,
        access: states[index],
        lessons: module.lessons.map(lesson => {
          const overridden = lessonForced.has(lesson.id) || states[index].overridden;
          let access = states[index];

          if (overridden) {
            access = { locked: false, unlockAt: null, overridden: true, condition: null };
          } else if (!access.locked) {
            // Check explicit prerequisites first
            const unmetPrereqs: string[] = [];
            for (const prereq of lesson.prerequisites) {
              const label = 'Day ' + prereq.prerequisiteLesson.day + ' · ' + prereq.prerequisiteLesson.title;
              if (prereq.requireCompletion && !completedSet.has(prereq.prerequisiteLessonId)) {
                unmetPrereqs.push('Complete ' + label);
              } else if (prereq.minQuizScore != null && (bestScoreByLesson.get(prereq.prerequisiteLessonId) ?? -1) < prereq.minQuizScore) {
                unmetPrereqs.push('Score at least ' + prereq.minQuizScore + '% on ' + label);
              } else if (prereq.requireAssignmentApproval && !approvedLessonIds.has(prereq.prerequisiteLessonId)) {
                unmetPrereqs.push('Receive faculty approval on ' + label);
              }
            }
            if (unmetPrereqs.length) {
              access = { ...states[index], locked: true, condition: unmetPrereqs[0] + ' first.' };
            } else if ((course.strictDays || lesson.dayLearningMaterial) && previous && !lesson.progress.length) {
              access = { ...states[index], locked: true, condition: 'Complete ' + previous + ' first.' };
            }
          }

          if (!previous && !lesson.progress.length) previous = 'Day ' + lesson.day + ' · ' + lesson.title;
          const { prerequisites: _prereqs, dayLearningMaterial, ...rest } = lesson;
          return { ...rest, dayLearning: Boolean(dayLearningMaterial), access };
        }),
      })),
    };
  });
}

export async function requireLessonRelease(studentId: string, courseId: string, moduleId: string, lessonId: string, client?: Prisma.TransactionClient) {
  const [course] = await studentCourses(studentId, courseId, client);
  const module = course?.modules.find(item => item.id === moduleId);
  ensure(module, 404, 'Lesson unavailable');
  const day = module.lessons.find(l => l.id === lessonId);
  ensure(day, 404, 'Lesson unavailable');
  ensure(!day.access.locked, 423, day.access.condition ?? 'This lesson is scheduled for later.');
  ensure(!module.access.locked || day.access.overridden, 423, module.access.condition ?? 'This week is locked. Check the course schedule for its opening date.');
}

export async function accessibleLesson(user: Identity, lessonId: string, client: Prisma.TransactionClient = db) {
  const lesson = await client.lesson.findFirst({ where: { id: lessonId, module: { course: courseScope(user) } }, include: { module: true } });
  ensure(lesson, 404, 'Lesson unavailable');
  if (user.roleName === 'STUDENT') await requireLessonRelease(user.id, lesson.module.courseId, lesson.moduleId, lesson.id, client);
  return lesson;
}
