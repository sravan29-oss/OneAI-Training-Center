import { Prisma } from '@prisma/client';
import { db, ensure } from './core.js';
import { isReadingFile, sectionCategory, sectionsSchema } from '../shared/studio.js';

export async function pathState(studentId: string, lessonId: string, tx: Prisma.TransactionClient = db) {
  const lesson = await tx.lesson.findUniqueOrThrow({ where: { id: lessonId }, select: { managed: true, live: true } });
  const sections = sectionsSchema.parse(lesson.live);
  const [workspace, sectionProgressRows, videoProgressRows, quizzes, assignments] = await Promise.all([
    tx.learningWorkspace.findUnique({ where: { studentId_lessonId: { studentId, lessonId } } }),
    tx.sectionProgress.findMany({ where: { studentId, lessonId } }),
    tx.videoProgress.findMany({ where: { studentId, lessonId } }),
    tx.quiz.findMany({
      where: { lessonId, isPublished: true, status: 'READY', archivedAt: null },
      select: {
        id: true,
        title: true,
        passPercent: true,
        maxAttempts: true,
        versionGroupId: true,
        attempts: { where: { studentId }, select: { id: true, passed: true, score: true, submittedAt: true } },
      },
    }),
    tx.assignment.findMany({
      where: { lessonId },
      select: {
        id: true,
        title: true,
        maxMarks: true,
        submissions: { where: { studentId }, select: { id: true, marks: true, gradedAt: true, submittedAt: true } },
      },
    }),
  ]);

  const groupIds = quizzes.map(q => q.versionGroupId).filter((v): v is string => Boolean(v));
  const passedGroupRows = groupIds.length
    ? await tx.quizAttempt.findMany({
        where: { studentId, passed: true, quiz: { versionGroupId: { in: groupIds } } },
        select: { quiz: { select: { versionGroupId: true } } },
      })
    : [];
  const passedGroups = new Set(passedGroupRows.map(r => r.quiz.versionGroupId).filter(Boolean));
  const spMap = new Map(sectionProgressRows.map(r => [r.sectionKey, r]));
  const vpMap = new Map(videoProgressRows.map(r => [r.sectionKey, r]));
  const legacyCompleted = new Set(workspace?.completed ?? []);

  let waiting = '';
  let waitingReason = '';

  const steps = sections.map(section => {
    const cat = sectionCategory(section.kind);
    const sp = spMap.get(section.id);
    const vp = vpMap.get(section.id);

    let complete = false;
    let statusDetail = '';

    if (cat === 'quiz') {
      complete = quizzes.length > 0 && quizzes.every(q =>
        q.attempts.some(a => a.passed) || (q.versionGroupId ? passedGroups.has(q.versionGroupId) : false),
      );
      if (!complete && quizzes.length) {
        const used = quizzes.reduce((sum, q) => sum + q.attempts.filter(a => a.submittedAt).length, 0);
        const totalAllowed = quizzes.reduce((sum, q) => sum + q.maxAttempts, 0);
        statusDetail = used ? `Best attempt not yet passed (${used}/${totalAllowed} attempts used)` : 'Quiz not passed yet';
      } else if (!quizzes.length) {
        statusDetail = 'No quiz attached';
      } else {
        statusDetail = 'Quiz passed';
      }
    } else if (cat === 'assignment') {
      complete = assignments.length > 0 && assignments.every(a =>
        a.submissions.some(s => !section.approval || (!!s.gradedAt && (s.marks ?? -1) >= section.minMarks)),
      );
      if (!complete && assignments.length) {
        const anySubmitted = assignments.some(a => a.submissions.length > 0);
        const anyGradedBelow = assignments.some(a => a.submissions.some(s => !!s.gradedAt && (s.marks ?? -1) < section.minMarks));
        if (anyGradedBelow) {
          statusDetail = `Requires at least ${section.minMarks} marks from faculty`;
        } else if (anySubmitted && section.approval) {
          statusDetail = 'Submitted · Awaiting faculty grading & approval';
        } else {
          statusDetail = 'Submission required';
        }
      } else if (complete) {
        statusDetail = section.approval ? 'Approved by faculty' : 'Submitted';
      }
    } else if (cat === 'video') {
      complete = vp ? vp.completed : legacyCompleted.has(section.id);
      const watched = vp?.watchedSeconds ?? Number((workspace?.seconds as Record<string, unknown> | null)?.[section.id] ?? 0);
      statusDetail = complete ? 'Watched & confirmed' : watched > 0 ? `Watched ${Math.round(watched)}s · Confirm completion when finished` : 'Watch lecture & confirm completion';
    } else {
      complete = sp ? sp.completed : legacyCompleted.has(section.id);
      statusDetail = complete ? 'Completed' : section.required ? 'Required to continue' : 'Optional reading';
    }

    const locked = !!waiting;
    const reason = waiting ? (waitingReason || 'Complete ' + waiting + ' first.') : '';

    if (!waiting && section.required && !complete) {
      waiting = section.title;
      if (cat === 'assignment') waitingReason = statusDetail ? `${section.title}: ${statusDetail}` : '';
      else if (cat === 'quiz') waitingReason = `Pass the quiz in ${section.title} first.`;
      else if (cat === 'video') waitingReason = `Watch and confirm completion of ${section.title} first.`;
    }

    return {
      ...section,
      category: cat,
      complete,
      locked,
      reason,
      statusDetail,
      videoProgress: vp ?? null,
    };
  });

  const requiredSteps = steps.filter(s => s.required);
  const completedRequiredCount = requiredSteps.filter(s => s.complete).length;
  const remainingRequirements = steps.filter(s => s.required && !s.complete).map(s => ({ id: s.id, title: s.title, detail: s.statusDetail }));

  return {
    managed: lesson.managed,
    steps,
    waiting,
    waitingReason,
    remainingRequirements,
    overallProgress: steps.length ? Math.round((100 * steps.filter(s => s.complete).length) / steps.length) : 0,
    requiredProgress: requiredSteps.length ? Math.round((100 * completedRequiredCount) / requiredSteps.length) : 100,
    workspace,
  };
}

export async function requireActivity(studentId: string, lessonId: string, kind: 'Assignment' | 'Quiz', tx: Prisma.TransactionClient) {
  const state = await pathState(studentId, lessonId, tx);
  if (!state.managed) return;
  const cat = kind.toLowerCase();
  const section = state.steps.find(s => sectionCategory(s.kind) === cat);
  if (kind === 'Quiz' && !section) {
    // Allow auto-generated / standalone lesson assessments when no Quiz step restricts order
    return;
  }
  ensure(section && !section.locked, 423, section?.reason || 'This activity is outside the published learning path.');
}

export async function finishPath(studentId: string, lessonId: string, tx: Prisma.TransactionClient = db) {
  const state = await pathState(studentId, lessonId, tx);
  const lesson = await tx.lesson.findUniqueOrThrow({ where: { id: lessonId }, select: { dayLearningMaterial: true } });
  if (lesson.dayLearningMaterial) return state;
  if (state.managed && state.steps.length && !state.waiting) {
    const key = { studentId, lessonId };
    await tx.lessonProgress.upsert({ where: { studentId_lessonId: key }, update: {}, create: key });
  }
  if (!state.managed) await finishLegacyReading(studentId, lessonId, tx);
  return state;
}

export async function finishLegacyReading(studentId: string, lessonId: string, tx: Prisma.TransactionClient) {
  const key = { studentId, lessonId };
  const confirmed = await tx.lessonReading.findMany({ where: { ...key, confirmedAt: { not: null } }, select: { resourceKey: true } });
  if (!confirmed.length) return 'the lesson reading';
  const lesson = await tx.lesson.findUniqueOrThrow({ where: { id: lessonId }, select: {
    dayLearningMaterial: true,
    files: { where: { published: true }, select: { id: true, mime: true } },
    quizzes: { where: { required: true, isPublished: true, status: 'READY', archivedAt: null, attempts: { none: { studentId, passed: true } } }, select: { id: true, versionGroupId: true } },
    assignments: { where: { submissions: { none: { studentId } } }, select: { id: true }, take: 1 },
    module: { select: { course: { select: { requireRequiredQuizzes: true, requireAllAssignments: true } } } },
  } });
  if (lesson.dayLearningMaterial) return 'the day assessment';
  const files = lesson.files.filter(file => isReadingFile(file.mime));
  if (!files.length || files.some(file => !confirmed.some(record => record.resourceKey === file.id))) return 'the lesson reading';
  const { requireRequiredQuizzes, requireAllAssignments } = lesson.module.course;
  if (requireRequiredQuizzes && lesson.quizzes.length) {
    const gids = lesson.quizzes.map(q => q.versionGroupId).filter((v): v is string => Boolean(v));
    const passedGroups = gids.length
      ? new Set((await tx.quizAttempt.findMany({
          where: { studentId, passed: true, quiz: { versionGroupId: { in: gids } } },
          select: { quiz: { select: { versionGroupId: true } } },
        })).map(r => r.quiz.versionGroupId).filter(Boolean))
      : new Set<string | null>();
    if (lesson.quizzes.some(q => !q.versionGroupId || !passedGroups.has(q.versionGroupId))) {
      return 'the required quiz';
    }
  }
  if (requireAllAssignments && lesson.assignments.length) return 'the required assignment';
  await tx.lessonProgress.upsert({ where: { studentId_lessonId: key }, update: {}, create: key });
}
