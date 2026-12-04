import { randomUUID } from 'node:crypto';
import type { Prisma } from '@prisma/client';
import {
  autoAssessmentPolicySchema,
  defaultAutoAssessmentPolicy,
  isChoiceQuestionType,
  type AssessmentPublishMode,
  type AutoAssessmentPolicy,
} from '../shared/assessment.js';
import { audit, db, ensure, serializable } from './core.js';
import { readStoredFile } from './teaching-storage.js';
import { extractLessonTextDetails, extractMaterialByMime, extractYouTubeTranscript, sha256Hex, type ExtractedContent } from './content-extractor.js';
import { sectionsSchema } from '../shared/studio.js';
import { generatePreparedDayLesson, generateValidatedAssessment } from './assessment-ai.js';
import { dayLearningPolicySchema, dayMaterialSchema, lessonGenerationResultSchema, materialGenerationOptions, type DayGenerationPhases, type MaterialGenerationOptions } from '../shared/day-learning.js';
import { daySourceHash, daySourceKind, daySourceSnapshot, daySourcesSchema, extractDaySources, readDaySourceExtractions } from './day-learning-sources.js';

export async function enqueueDayLearning(
  lessonId: string, triggeredById?: string | null, force = false,
  options?: MaterialGenerationOptions & { automatic?: boolean; resumeFailed?: boolean },
) {
  const target = await db.lesson.findUnique({ where: { id: lessonId }, select: { dayLearningMaterial: true } });
  if (!target?.dayLearningMaterial) return undefined;
  const result = await serializable(async tx => {
    await tx.$queryRaw`SELECT id FROM "Lesson" WHERE id = ${lessonId} FOR UPDATE`;
    const lesson = await tx.lesson.findUnique({
      where: { id: lessonId },
      include: { module: { include: { course: { select: { dayLearningPolicy: true } } } } },
    });
    if (!lesson?.dayLearningMaterial || !lesson.module.course.dayLearningPolicy) return undefined;
    const config = await getAutoAssessmentConfig(tx);
    if (!config.enabled && !force && (!options || options.automatic)) return { skipped: true, deduplicated: false, job: null };
    const policy = dayLearningPolicySchema.parse(lesson.module.course.dayLearningPolicy);
    const material = dayMaterialSchema.parse(lesson.dayLearningMaterial);
    const sources = await daySourceSnapshot(tx, lesson.id, material);
    const sourceHash = daySourceHash(lesson.title, policy, material, sources);
    const generation = materialGenerationOptions.parse(options ?? {});
    const matching = await tx.contentProcessingJob.findMany({
      where: { lessonId, sourceKind: daySourceKind, sourceHash },
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
    });
    const latest = matching.find(job => {
      const snapshot = job.configSnapshot as { generation?: unknown };
      const old = materialGenerationOptions.parse(snapshot?.generation ?? {});
      return old.output === generation.output && old.language === generation.language;
    });
    if (options?.resumeFailed && latest && ['PENDING', 'PROCESSING', 'EXTRACTING', 'GENERATING', 'VALIDATING', 'READY'].includes(latest.status)) {
      return { skipped: false, deduplicated: true, job: latest, existingAssessmentId: latest.assessmentId ?? undefined };
    }
    if (options?.resumeFailed && latest && ['FAILED', 'AWAITING_TRANSCRIPT', 'CANCELLED'].includes(latest.status)) {
      const job = await tx.contentProcessingJob.update({ where: { id: latest.id }, data: {
        status: 'PENDING', progress: 5, retryCount: 0, nextRetryAt: null, lockedAt: null, completedAt: null,
        errorMessage: null, stageMessage: 'Retrying unfinished generation steps.',
      } });
      return { skipped: false, deduplicated: false, job };
    }
    if (!force && latest && latest.status !== 'CANCELLED') {
      const hasLesson = generation.output === 'ASSESSMENT' || lessonGenerationResultSchema.safeParse(latest.generationResult).success;
      const verifiedQuestions = latest.assessmentId && await tx.questionSourceEvidence.count({ where: { question: { quizId: latest.assessmentId } } });
      const hasAssessment = generation.output === 'LEARNING' || verifiedQuestions === policy.questionCount;
      if (latest.status !== 'READY' || hasLesson && hasAssessment) {
        return { skipped: false, deduplicated: true, job: latest, existingAssessmentId: latest.assessmentId ?? undefined };
      }
    }
    await tx.contentProcessingJob.updateMany({
      where: { lessonId, sourceKind: daySourceKind, status: { in: ['PENDING', 'PROCESSING', 'EXTRACTING', 'GENERATING', 'VALIDATING'] },
        OR: [{ sourceHash: { not: sourceHash } }, ...(force && latest ? [{ id: latest.id }] : [])] },
      data: { status: 'CANCELLED', completedAt: new Date(), lockedAt: null, stageMessage: 'Superseded by updated day materials or settings.' },
    });
    if (!sources.length) return { skipped: true, deduplicated: false, job: null };
    const extractions = await readDaySourceExtractions(tx, lessonId, sources);
    const job = await tx.contentProcessingJob.create({ data: {
      courseId: lesson.module.courseId, moduleId: lesson.moduleId, lessonId,
      sourceKind: daySourceKind, sourceName: `Day ${lesson.day} · ${lesson.title}`, sourceHash,
      triggeredById, progress: 5, stageMessage: 'Day materials queued for lesson and assessment generation.',
      configSnapshot: { dayPolicy: policy, material, sources, generation, publishMode: 'ADMIN_REVIEW' },
      sourceProgress: sources.map(source => ({ id: source.id, name: source.title, status: extractions.has(source.id) ? 'EXTRACTED' : 'UPLOADED' })),
    } });
    return { skipped: false, deduplicated: false, job };
  });
  if (result?.job?.status === 'PENDING' && process.env.NODE_ENV !== 'test') kickAssessmentWorker();
  return result;
}

export type AutoAssessmentConfig = {
  enabled: boolean;
  publishMode: AssessmentPublishMode;
  policy: AutoAssessmentPolicy;
};

const legacyUneditedDefaultsJson = JSON.stringify({
  timeLimitMinutes: 15,
  passPercent: 70,
  maxAttempts: 3,
  requiredForCertification: true,
  languageMode: 'auto',
  mcqCount: 10,
  trueFalseCount: 5,
  fillBlankCount: 5,
  shortAnswerCount: 3,
  scenarioCount: 2,
  includeCodingWhenRelevant: true,
});

export async function getAutoAssessmentConfig(client: Prisma.TransactionClient = db): Promise<AutoAssessmentConfig> {
  const rows = await client.setting.findMany({
    where: { key: { in: ['autoAssessmentEnabled', 'autoAssessmentPublishMode', 'autoAssessmentDefaults'] } },
  });
  const map = new Map(rows.map(r => [r.key, r.value]));
  const enabled = map.get('autoAssessmentEnabled') !== 'false';
  const rawMode = map.get('autoAssessmentPublishMode');
  const publishMode: AssessmentPublishMode = rawMode === 'ADMIN_REVIEW' ? 'ADMIN_REVIEW' : 'AUTO_PUBLISH';
  let policy = defaultAutoAssessmentPolicy;
  const rawDefaults = map.get('autoAssessmentDefaults');
  if (rawDefaults && rawDefaults !== legacyUneditedDefaultsJson) {
    try {
      const parsed = autoAssessmentPolicySchema.safeParse(JSON.parse(rawDefaults));
      if (parsed.success) policy = parsed.data;
    } catch {}
  }
  return { enabled, publishMode, policy };
}

export async function saveAutoAssessmentConfig(
  actorId: string,
  input: { enabled?: boolean; publishMode?: AssessmentPublishMode; policy?: Partial<AutoAssessmentPolicy> },
) {
  return db.$transaction(async tx => {
    const current = await getAutoAssessmentConfig(tx);
    const nextEnabled = input.enabled ?? current.enabled;
    const nextPublishMode = input.publishMode ?? current.publishMode;
    const nextPolicy = input.policy
      ? autoAssessmentPolicySchema.parse({ ...current.policy, ...input.policy })
      : current.policy;

    await tx.setting.upsert({
      where: { key: 'autoAssessmentEnabled' },
      create: { key: 'autoAssessmentEnabled', value: String(nextEnabled) },
      update: { value: String(nextEnabled) },
    });
    await tx.setting.upsert({
      where: { key: 'autoAssessmentPublishMode' },
      create: { key: 'autoAssessmentPublishMode', value: nextPublishMode },
      update: { value: nextPublishMode },
    });
    await tx.setting.upsert({
      where: { key: 'autoAssessmentDefaults' },
      create: { key: 'autoAssessmentDefaults', value: JSON.stringify(nextPolicy) },
      update: { value: JSON.stringify(nextPolicy) },
    });
    await tx.auditLog.create({
      data: { actorId, action: 'settings.auto_assessment', target: nextPublishMode },
    });

    return { enabled: nextEnabled, publishMode: nextPublishMode, policy: nextPolicy };
  });
}

export type EnqueueJobInput = {
  lessonId: string;
  contentId?: string | null;
  sourceKind: 'FILE' | 'COURSE_RESOURCE' | 'LESSON_TEXT' | 'VIDEO_URL';
  sourceName: string;
  sourceHash: string;
  triggeredById?: string | null;
  forceRegenerate?: boolean;
  policyOverride?: Partial<AutoAssessmentPolicy>;
  bypassEnabledCheck?: boolean;
};

export async function enqueueLessonAssessmentJob(input: EnqueueJobInput) {
  const dayJob = await enqueueDayLearning(input.lessonId, input.triggeredById, input.forceRegenerate);
  if (dayJob) return dayJob;
  const config = await getAutoAssessmentConfig();
  if (!input.bypassEnabledCheck && !config.enabled) {
    return { skipped: true as const, reason: 'Automatic assessment generation is disabled in settings.', job: null, deduplicated: false };
  }

  const lesson = await db.lesson.findUnique({
    where: { id: input.lessonId },
    select: { id: true, moduleId: true, module: { select: { courseId: true } } },
  });
  ensure(lesson, 404, 'Lesson unavailable');

  const mergedPolicy = input.policyOverride
    ? autoAssessmentPolicySchema.parse({ ...config.policy, ...input.policyOverride })
    : config.policy;
  const effectiveHash = input.policyOverride
    ? sha256Hex(`${input.sourceHash}:${JSON.stringify(mergedPolicy)}`)
    : input.sourceHash;

  if (!input.forceRegenerate) {
    const activeJob = await db.contentProcessingJob.findFirst({
      where: {
        lessonId: lesson.id,
        sourceHash: effectiveHash,
        status: { in: ['PENDING', 'PROCESSING', 'EXTRACTING', 'GENERATING', 'VALIDATING'] },
      },
      orderBy: { createdAt: 'desc' },
    });
    if (activeJob) {
      return { skipped: false as const, deduplicated: true, job: activeJob };
    }

    const existingReadyQuiz = await db.quiz.findFirst({
      where: {
        lessonId: lesson.id,
        sourceHash: effectiveHash,
        status: 'READY',
        archivedAt: null,
      },
      select: { id: true },
    });
    if (existingReadyQuiz) {
      const priorJob = await db.contentProcessingJob.findFirst({
        where: { lessonId: lesson.id, sourceHash: effectiveHash, status: 'READY' },
        orderBy: { createdAt: 'desc' },
      });
      return { skipped: false as const, deduplicated: true, job: priorJob, existingAssessmentId: existingReadyQuiz.id };
    }
  }

  const job = await db.contentProcessingJob.create({
    data: {
      courseId: lesson.module.courseId,
      moduleId: lesson.moduleId,
      lessonId: lesson.id,
      contentId: input.contentId ?? null,
      sourceKind: input.sourceKind,
      sourceName: input.sourceName.slice(0, 180),
      sourceHash: effectiveHash,
      triggeredById: input.triggeredById ?? null,
      forceRegenerate: Boolean(input.forceRegenerate),
      status: 'PENDING',
      progress: 5,
      stageMessage: 'Content received. Queued for extraction & AI analysis.',
      configSnapshot: { policy: mergedPolicy, publishMode: config.publishMode },
    },
  });

  if (process.env.NODE_ENV !== 'test') {
    kickAssessmentWorker();
  }

  return { skipped: false as const, deduplicated: false, job };
}

async function resolveJobContent(job: {
  id: string;
  lessonId: string;
  contentId: string | null;
  sourceKind: string;
  sourceName: string;
}): Promise<ExtractedContent> {
  if (job.sourceKind === 'FILE' && job.contentId) {
    const tf = await db.teachingFile.findUnique({ where: { id: job.contentId } });
    if (!tf) {
      return {
        ok: false,
        method: 'unsupported',
        text: '',
        charCount: 0,
        wordCount: 0,
        sourceTitle: job.sourceName,
        languageHint: 'en',
        hasCodeSignals: false,
        limitations: ['The uploaded teaching file was removed before processing finished.'],
        errorMessage: 'Uploaded file is no longer present for extraction.',
        blocks: [],
        sourceHash: sha256Hex(job.id),
      };
    }
    const bytes = await readStoredFile(tf.objectKey);
    const extracted = await extractMaterialByMime({
      name: tf.title || tf.name,
      mime: tf.mime,
      buffer: bytes,
      cachedExtracted: tf.extracted,
    });
    if (extracted.ok && extracted.text && (!tf.extracted || tf.extracted !== extracted.text.slice(0, 200000))) {
      await db.teachingFile.update({
        where: { id: tf.id },
        data: { extracted: extracted.text.slice(0, 200000) },
      }).catch(() => {});
    }
    return extracted;
  }

  if (job.sourceKind === 'COURSE_RESOURCE' && job.contentId) {
    const cr = await db.courseResource.findUnique({
      where: { id: job.contentId },
      include: { teachingFile: true },
    });
    if (!cr) {
      return {
        ok: false,
        method: 'unsupported',
        text: '',
        charCount: 0,
        wordCount: 0,
        sourceTitle: job.sourceName,
        languageHint: 'en',
        hasCodeSignals: false,
        limitations: ['The course resource was deleted before processing completed.'],
        errorMessage: 'Resource unavailable for extraction.',
        blocks: [],
        sourceHash: sha256Hex(job.id),
      };
    }
    if (cr.teachingFile) {
      const bytes = await readStoredFile(cr.teachingFile.objectKey);
      return extractMaterialByMime({
        name: cr.title || cr.teachingFile.name,
        mime: cr.teachingFile.mime,
        buffer: bytes,
        cachedExtracted: cr.teachingFile.extracted,
      });
    }
    if (cr.objectKey) {
      const bytes = await readStoredFile(cr.objectKey);
      return extractMaterialByMime({
        name: cr.title || cr.fileName || 'Resource',
        mime: cr.mime,
        buffer: bytes,
        cachedExtracted: cr.extractedText,
      });
    }
    if (cr.kind === 'VIDEO' && cr.url) {
      return extractYouTubeTranscript(cr.url, cr.title || job.sourceName);
    }
    return extractMaterialByMime({
      name: cr.title,
      mime: cr.kind === 'VIDEO' ? 'video/mp4' : 'text/plain',
      buffer: cr.description.trim().length >= 60 ? Buffer.from(cr.description, 'utf8') : null,
    });
  }

  if (job.sourceKind === 'VIDEO_URL') {
    let targetUrl = '';
    if (job.contentId?.startsWith('section:')) {
      const sectionId = job.contentId.slice('section:'.length);
      const lesson = await db.lesson.findUnique({ where: { id: job.lessonId }, select: { draft: true, live: true } });
      const draftSections = lesson ? sectionsSchema.safeParse(lesson.draft) : null;
      const liveSections = lesson ? sectionsSchema.safeParse(lesson.live) : null;
      const sections = draftSections?.success && draftSections.data.length
        ? draftSections.data
        : liveSections?.success ? liveSections.data : [];
      targetUrl = sections.find(s => s.id === sectionId)?.url ?? '';
    } else if (job.contentId) {
      const cr = await db.courseResource.findUnique({ where: { id: job.contentId }, select: { url: true } });
      targetUrl = cr?.url ?? '';
    }
    if (targetUrl) {
      return extractYouTubeTranscript(targetUrl, job.sourceName);
    }
    return extractMaterialByMime({ name: job.sourceName, mime: 'video/mp4', buffer: null });
  }

  // LESSON_TEXT (or fallback full lesson text extraction)
  const lesson = await db.lesson.findUnique({
    where: { id: job.lessonId },
    select: { id: true, day: true, title: true, draft: true, live: true, content: true },
  });
  if (!lesson) {
    return {
      ok: false,
      method: 'lesson-structured',
      text: '',
      charCount: 0,
      wordCount: 0,
      sourceTitle: job.sourceName,
      languageHint: 'en',
      hasCodeSignals: false,
      limitations: ['Target lesson was deleted.'],
      errorMessage: 'Target lesson could not be found.',
      blocks: [],
      sourceHash: sha256Hex(job.id),
    };
  }
  return extractLessonTextDetails(lesson);
}

const staleLeaseMs = 3 * 60_000;

export async function recoverInterruptedJobs() {
  const cutoff = new Date(Date.now() - staleLeaseMs);
  const stuck = await db.contentProcessingJob.findMany({
    where: {
      status: { in: ['PROCESSING', 'EXTRACTING', 'GENERATING', 'VALIDATING'] },
      lockedAt: { lt: cutoff },
    },
    select: { id: true, retryCount: true, maxRetries: true },
  });

  for (const job of stuck) {
    const where = { id: job.id, status: { in: ['PROCESSING', 'EXTRACTING', 'GENERATING', 'VALIDATING'] }, lockedAt: { lt: cutoff } };
    if (job.retryCount >= job.maxRetries) {
      await db.contentProcessingJob.updateMany({
        where,
        data: {
          status: 'FAILED',
          progress: 100,
          lockedAt: null,
          completedAt: new Date(),
          errorMessage: 'Processing failed after repeated server interruptions. Retry manually.',
        },
      });
    } else {
      await db.contentProcessingJob.updateMany({
        where,
        data: {
          status: 'PENDING',
          lockedAt: null,
          nextRetryAt: new Date(),
          retryCount: job.retryCount + 1,
          stageMessage: 'Recovered after server restart; resuming job.',
        },
      });
    }
  }
  return stuck.length;
}

export async function processJobById(
  jobId: string,
  options?: { retryDelayMs?: number; timeoutMs?: number },
): Promise<boolean> {
  const now = new Date();
  const staleCutoff = new Date(Date.now() - staleLeaseMs);
  const claimed = await db.contentProcessingJob.updateMany({
    where: {
      id: jobId,
      OR: [
        { status: 'PENDING', OR: [{ nextRetryAt: null }, { nextRetryAt: { lte: now } }] },
        { status: { in: ['PROCESSING', 'EXTRACTING', 'GENERATING', 'VALIDATING'] }, lockedAt: { lt: staleCutoff } },
      ],
    },
    data: {
      status: 'PROCESSING',
      progress: 15,
      stageMessage: 'Starting content processing pipeline…',
      lockedAt: now,
      startedAt: now,
      errorMessage: null,
    },
  });
  if (!claimed.count) return false;

  const jobStart = Date.now();
  const job = await db.contentProcessingJob.findUnique({
    where: { id: jobId },
    include: {
      course: { select: { id: true, title: true, level: true } },
      module: { select: { id: true, title: true } },
      lesson: { select: { id: true, day: true, title: true } },
    },
  });
  if (!job) return false;
  const active = { id: job.id, startedAt: now, status: { in: ['PROCESSING', 'EXTRACTING', 'GENERATING', 'VALIDATING'] } };
  const updateJob = async (data: Prisma.ContentProcessingJobUpdateManyMutationInput) => {
    if (job.sourceKind !== daySourceKind || (data.status !== 'FAILED' && data.status !== 'AWAITING_TRANSCRIPT')) {
      return db.contentProcessingJob.updateMany({ where: active, data });
    }
    return db.$transaction(async tx => {
      const updated = await tx.contentProcessingJob.updateMany({ where: active, data });
      if (updated.count) {
        const recipients = await tx.user.findMany({
          where: { active: true, OR: [{ roleName: 'ADMIN' }, { faculty: { courses: { some: { courseId: job.courseId } } } }] },
          select: { id: true },
        });
        await tx.notification.createMany({ data: recipients.map(recipient => ({
          userId: recipient.id, message: `Day ${job.lesson.day} of ${job.course.title} needs attention. Review its generation status in Courses and lessons.`,
        })) });
      }
      return updated;
    });
  };
  const heartbeat = setInterval(() => void updateJob({ lockedAt: new Date() }).catch(() => {}), 30_000);

  try {
    if (!(await updateJob({ status: 'EXTRACTING', progress: 30, stageMessage: 'Extracting readable content…' })).count) return true;

    const snapshot = (job.configSnapshot && typeof job.configSnapshot === 'object' ? job.configSnapshot : {}) as {
      policy?: Partial<AutoAssessmentPolicy>;
      publishMode?: AssessmentPublishMode;
      dayPolicy?: unknown;
      material?: unknown;
      sources?: unknown;
      generation?: unknown;
    };
    const dayPolicy = job.sourceKind === daySourceKind ? dayLearningPolicySchema.parse(snapshot.dayPolicy) : null;
    const daySources = dayPolicy ? daySourcesSchema.parse(snapshot.sources) : null;
    const dayMaterial = dayPolicy ? dayMaterialSchema.parse(snapshot.material) : undefined;
    const generation = materialGenerationOptions.parse(snapshot.generation ?? {});
    const cached = daySources ? await readDaySourceExtractions(db, job.lessonId, daySources) : new Map();
    const sourceProgress = daySources?.map(source => ({
      id: source.id, name: source.title, status: cached.has(source.id) ? 'EXTRACTED' : 'UPLOADED', error: '',
    })) ?? [];
    const extracted = daySources ? await extractDaySources(db, daySources, job.lesson.title, job.lessonId, cached, async (id, status, error) => {
      const source = sourceProgress.find(item => item.id === id);
      if (source) Object.assign(source, { status, error: error ?? '' });
      const completed = sourceProgress.filter(item => item.status === 'EXTRACTED' || item.status === 'FAILED').length;
      await updateJob({ sourceProgress, progress: 30 + Math.floor(25 * completed / sourceProgress.length) });
    }) : await resolveJobContent(job);
    if (!extracted.ok) {
      const nextStatus = extracted.awaitingTranscript ? 'AWAITING_TRANSCRIPT' : 'FAILED';
      await updateJob({
          status: nextStatus,
          progress: 100,
          stageMessage: extracted.awaitingTranscript
            ? 'Awaiting video transcript or captions.'
            : 'Content extraction failed',
          errorMessage: extracted.errorMessage || 'Could not extract readable content from this source.',
          limitations: extracted.limitations,
          lockedAt: null,
          completedAt: new Date(),
          durationMs: Date.now() - jobStart,
      });
      if (process.env.NODE_ENV !== 'test') {
        console.error(JSON.stringify({
          event: 'assessment_job_extraction_incomplete',
          jobId: job.id,
          lessonId: job.lessonId,
          status: nextStatus,
          error: extracted.errorMessage,
        }));
      }
      return true;
    }

    const liveConfig = await getAutoAssessmentConfig();
    const policy = autoAssessmentPolicySchema.parse({
      ...liveConfig.policy, ...(snapshot.policy ?? {}),
      ...(dayMaterial?.generationKey && { languageMode: generation.language }),
      ...(dayPolicy && {
        timeLimitMinutes: dayPolicy.timeLimitMinutes, maxAttempts: dayPolicy.maxAttempts, passPercent: dayPolicy.passPercent,
        requiredForCertification: true, mcqCount: dayPolicy.questionCount, trueFalseCount: 0, fillBlankCount: 0,
        shortAnswerCount: 0, scenarioCount: 0, includeCodingWhenRelevant: false,
      }),
    });
    const publishMode: AssessmentPublishMode = snapshot.publishMode ?? liveConfig.publishMode;

    if (!(await updateJob({
        status: 'GENERATING',
        progress: 60,
        stageMessage: `Analyzing ${extracted.wordCount} words and generating ${generation.output === 'LEARNING' ? 'learning content' : 'assessment'}…`,
        limitations: extracted.limitations,
        lockedAt: new Date(),
    })).count) return true;

    const siblingQuestions = dayMaterial?.generationKey && generation.output !== 'LEARNING'
      ? await db.question.findMany({
          where: { quiz: { courseId: job.courseId, lessonId: { not: job.lessonId }, generationSource: 'AI_DAY', archivedAt: null } },
          select: { text: true }, orderBy: { createdAt: 'desc' }, take: 80,
        })
      : [];
    const input = {
      courseTitle: job.course.title,
      courseLevel: job.course.level,
      moduleTitle: job.module.title,
      lessonDay: job.lesson.day,
      lessonTitle: job.lesson.title,
      extracted,
      policy,
      dayQuestionCount: dayPolicy?.questionCount,
      assessmentOnly: Boolean(dayPolicy),
      avoidQuestions: siblingQuestions.map(question => question.text),
      lessonGuidance: dayMaterial && { description: dayMaterial.description, objectives: dayMaterial.objectives, topics: dayMaterial.topics },
      retryDelayMs: options?.retryDelayMs,
      timeoutMs: options?.timeoutMs,
      onEvidenceReview: async () => {
        await updateJob({ status: 'VALIDATING', progress: 80, stageMessage: 'Checking questions and exact source quotes.' });
      },
    };
    const wantsLearning = dayPolicy && generation.output !== 'ASSESSMENT';
    const wantsAssessment = !dayPolicy || generation.output !== 'LEARNING';
    let learned = wantsLearning ? lessonGenerationResultSchema.safeParse(job.generationResult).data : undefined;
    const phases: DayGenerationPhases = {
      learning: { status: !wantsLearning ? 'SKIPPED' : learned ? 'READY' : 'PENDING' },
      assessment: { status: !wantsAssessment ? 'SKIPPED' : job.assessmentId ? 'READY' : 'PENDING' },
    };
    const failures: { errorMessage: string; retryable: boolean }[] = [];
    if (wantsLearning && !learned) {
      phases.learning.status = 'RUNNING';
      if (!(await updateJob({ generationPhases: phases, stageMessage: 'Preparing the lesson from selected materials.' })).count) return true;
      const result = await generatePreparedDayLesson(input);
      if (result.ok) {
        learned = result.prepared;
        phases.learning = { status: 'READY' };
      } else {
        failures.push(result);
        phases.learning = { status: 'FAILED', error: result.errorMessage };
      }
      if (!(await updateJob({ generationResult: learned, generationPhases: phases })).count) return true;
    }

    const needsAssessment = wantsAssessment && (!dayPolicy || !job.assessmentId);
    if (dayPolicy && needsAssessment) {
      phases.assessment.status = 'RUNNING';
      if (!(await updateJob({ generationPhases: phases, stageMessage: 'Generating the source-grounded assessment.' })).count) return true;
    }
    const aiResult = needsAssessment ? await generateValidatedAssessment(input) : null;
    if (aiResult && !aiResult.ok) {
      failures.push(aiResult);
      phases.assessment = { status: 'FAILED', error: aiResult.errorMessage };
    }
    const errorMessage = failures.map(result => result.errorMessage).join(' ');
    const finishFailedGeneration = async () => {
      if (failures.some(result => result.retryable) && job.retryCount < job.maxRetries) {
        const delayMs = options?.retryDelayMs ? options.retryDelayMs : Math.min(60_000, 5_000 * (2 ** job.retryCount));
        await updateJob({
            status: 'PENDING',
            retryCount: job.retryCount + 1,
            nextRetryAt: new Date(Date.now() + delayMs),
            lockedAt: null,
            progress: 20,
            stageMessage: `Retrying generation (${job.retryCount + 1}/${job.maxRetries})…`,
            errorMessage,
            generationPhases: dayPolicy ? phases : undefined,
        });
      } else {
        await updateJob({
            status: 'FAILED',
            progress: 100,
            stageMessage: dayPolicy ? 'Generation needs attention. Completed steps are saved.' : 'Assessment generation failed',
            errorMessage,
            generationPhases: dayPolicy ? phases : undefined,
            lockedAt: null,
            completedAt: new Date(),
            durationMs: Date.now() - jobStart,
        });
      }
    };
    if (aiResult && !aiResult.ok || !aiResult && failures.length) {
      await finishFailedGeneration();
      return true;
    }

    if (!(await updateJob({ status: 'VALIDATING', progress: 88, stageMessage: 'Saving validated generation output…' })).count) return true;

    const generationSource = dayPolicy ? 'AI_DAY' : extracted.method === 'video-multimodal-gemini' || extracted.method === 'video-transcript-youtube'
      ? 'AI_VIDEO'
      : extracted.method === 'image-ocr-gemini'
        ? 'AI_IMAGE'
        : job.sourceKind === 'LESSON_TEXT'
          ? 'AI_TEXT'
          : 'AI_FILE';

    const shouldAutoPublish = !dayPolicy && publishMode === 'AUTO_PUBLISH';
    await db.$transaction(async tx => {
      await tx.$queryRaw`SELECT id FROM "Lesson" WHERE id = ${job.lessonId} FOR UPDATE`;
      const retained = await tx.contentProcessingJob.updateMany({ where: active, data: { lockedAt: new Date() } });
      if (!retained.count) return;
      if (dayPolicy) {
        const current = await tx.lesson.findUniqueOrThrow({ where: { id: job.lessonId },
          select: { title: true, dayLearningMaterial: true, module: { select: { course: { select: { dayLearningPolicy: true } } } } },
        });
        const currentPolicy = dayLearningPolicySchema.parse(current.module.course.dayLearningPolicy);
        const currentMaterial = dayMaterialSchema.parse(current.dayLearningMaterial);
        const sources = await daySourceSnapshot(tx, job.lessonId, currentMaterial);
        if (daySourceHash(current.title, currentPolicy, currentMaterial, sources) !== job.sourceHash) {
          await tx.contentProcessingJob.update({ where: { id: job.id }, data: {
            status: 'CANCELLED', lockedAt: null, completedAt: new Date(), stageMessage: 'Materials changed while generation was running.',
          } });
          return;
        }
      }

      const completeJob = {
        status: 'READY', progress: 100, errorMessage: null, lockedAt: null,
        completedAt: new Date(), durationMs: Date.now() - jobStart,
      };
      const preparedLesson = learned && dayMaterial && { ...learned.lesson, material: {
        description: dayMaterial.description, objectives: dayMaterial.objectives,
        topics: dayMaterial.topics, minutes: dayMaterial.minutes, videos: dayMaterial.videos.map(({ url }) => ({ url })),
      } };
      if (!aiResult) {
        if (preparedLesson && job.assessmentId) {
          await tx.quiz.updateMany({ where: { id: job.assessmentId, lessonId: job.lessonId, isPublished: false, archivedAt: null }, data: {
            preparedLesson, learningObjectives: learned!.learningObjectives, keyConcepts: learned!.keyConcepts,
          } });
        }
        await tx.contentProcessingJob.update({ where: { id: job.id }, data: {
          ...completeJob, generationResult: learned, generationPhases: phases,
          stageMessage: job.assessmentId ? 'Lesson and assessment validated and ready for review.' : 'Learning content validated and ready for review.',
        } });
        return;
      }

      const existingAiAssessments = await tx.quiz.findMany({
        where: { lessonId: job.lessonId, generationSource: { not: 'MANUAL' } },
        orderBy: { revision: 'desc' },
        select: { id: true, revision: true, versionGroupId: true, isPublished: true, archivedAt: true },
      });

      const versionGroupId = existingAiAssessments.find(a => a.versionGroupId)?.versionGroupId ?? randomUUID();
      const nextVersion = (existingAiAssessments[0]?.revision ?? 0) + 1;
      const questions = aiResult.assessment.questions;
      const totalMarks = questions.reduce((sum, q) => sum + q.marks, 0);

      // Preserve ALL historical QuizAttempt records cleanly: archive previous active AI versions ONLY when publishing the new version automatically!
      if (shouldAutoPublish) {
        await tx.quiz.updateMany({
          where: { lessonId: job.lessonId, generationSource: { not: 'MANUAL' }, archivedAt: null },
          data: { archivedAt: new Date(), isPublished: false },
        });
      }

      const assessment = await tx.quiz.create({
        data: {
          courseId: job.courseId,
          moduleId: job.moduleId,
          lessonId: job.lessonId,
          title: aiResult.assessment.title || `Day ${job.lesson.day} · ${job.lesson.title} Assessment`,
          generationSource,
          status: 'READY',
          durationSeconds: policy.timeLimitMinutes * 60,
          passPercent: policy.passPercent,
          maxAttempts: policy.maxAttempts,
          totalMarks,
          required: policy.requiredForCertification,
          isPublished: shouldAutoPublish,
          revision: nextVersion,
          versionGroupId,
          sourceHash: job.sourceHash,
          sourceContentId: job.contentId,
          preparedLesson,
          sourceManifest: daySources?.map(source => source.kind === 'VIDEO'
            ? { id: source.id, kind: source.kind, title: source.title, url: source.url }
            : source),
          language: aiResult.assessment.language,
          aiModel: aiResult.provider,
          generationNotes: [
            `Method: ${extracted.method}`,
            ...extracted.limitations,
            ...aiResult.warnings,
          ].filter(Boolean).join(' | ').slice(0, 1500),
          learningObjectives: learned?.learningObjectives ?? aiResult.assessment.learningObjectives,
          keyConcepts: learned?.keyConcepts ?? aiResult.assessment.keyConcepts,
          questions: {
            create: questions.map((q, index) => {
              const hasChoices = isChoiceQuestionType(q.questionType) && q.options.length >= 2;
              const correctIndex = q.correctIndex ?? 0;
              const sourceEvidence = aiResult.evidence?.[index];
              return {
                position: index + 1,
                revision: nextVersion,
                questionType: q.questionType,
                difficulty: q.difficulty,
                marks: q.marks,
                topic: q.topic,
                sourceReference: q.sourceReference,
                sourceEvidence: sourceEvidence && { create: sourceEvidence },
                text: q.questionText,
                explanation: q.explanation,
                correctAnswerText: q.questionType === 'FILL_BLANK' && q.acceptedAnswers?.length
                  ? [q.correctAnswer, ...q.acceptedAnswers.filter(a => a !== q.correctAnswer)].join(' | ')
                  : q.correctAnswer,
                rubric: q.rubric ?? '',
                codingSpec: q.codingSpec ? (q.codingSpec as Prisma.InputJsonValue) : undefined,
                options: hasChoices
                  ? {
                      create: q.options.map((optText, optIndex) => ({
                        position: optIndex + 1,
                        text: optText,
                        correct: optIndex === correctIndex,
                      })),
                    }
                  : undefined,
              };
            }),
          },
        },
      });

      if (job.triggeredById) {
        const actorExists = await tx.user.findUnique({ where: { id: job.triggeredById }, select: { id: true, name: true, email: true, roleName: true } });
        if (actorExists) {
          await audit(tx, actorExists, 'assessment.ai_generated', `${job.lessonId}:${assessment.id}:v${nextVersion}`);
        }
      }

      phases.assessment = { status: 'READY' };
      await tx.contentProcessingJob.update({ where: { id: job.id }, data: {
        ...(failures.length ? {} : completeJob),
        generationResult: learned,
        generationPhases: dayPolicy ? phases : undefined,
        assessmentId: assessment.id,
        stageMessage: shouldAutoPublish
          ? `Assessment v${assessment.revision} ready and published.`
          : learned ? 'Lesson and assessment validated and ready for review.' : `Assessment v${assessment.revision} ready for admin review.`,
        limitations: [...extracted.limitations, ...aiResult.warnings],
      } });
    });
    if (failures.length) await finishFailedGeneration();
    return true;
  } catch (err) {
    const safeMsg = err instanceof Error ? err.message.slice(0, 500) : 'Unexpected processing failure';
    await updateJob({
        status: 'FAILED',
        progress: 100,
        stageMessage: 'Processing failed unexpectedly',
        errorMessage: safeMsg,
        lockedAt: null,
        completedAt: new Date(),
        durationMs: Date.now() - jobStart,
    }).catch(() => {});
    return true;
  } finally {
    clearInterval(heartbeat);
  }
}

export async function runPendingJobsOnce(options?: { limit?: number; retryDelayMs?: number; timeoutMs?: number }) {
  const limit = options?.limit ?? 10;
  let processed = 0;
  for (let i = 0; i < limit; i++) {
    const next = await db.contentProcessingJob.findFirst({
      where: {
        OR: [
          { status: 'PENDING', OR: [{ nextRetryAt: null }, { nextRetryAt: { lte: new Date() } }] },
          { status: { in: ['PROCESSING', 'EXTRACTING', 'GENERATING', 'VALIDATING'] }, lockedAt: { lt: new Date(Date.now() - staleLeaseMs) } },
        ],
      },
      orderBy: { createdAt: 'asc' },
      select: { id: true },
    });
    if (!next) break;
    const didWork = await processJobById(next.id, options);
    if (didWork) processed++;
    else break;
  }
  return processed;
}

export async function ensureLessonAssessmentEnqueued(lessonId: string, actorId?: string | null) {
  const dayJob = await enqueueDayLearning(lessonId, actorId);
  if (dayJob) return { ...dayJob, enqueued: !dayJob.skipped };
  const config = await getAutoAssessmentConfig();
  if (!config.enabled) return { enqueued: false as const, reason: 'disabled' };

  const [readyCount, existingJob] = await Promise.all([
    db.quiz.count({ where: { lessonId, status: 'READY', archivedAt: null } }),
    db.contentProcessingJob.findFirst({
      where: {
        lessonId,
        status: { in: ['PENDING', 'PROCESSING', 'EXTRACTING', 'GENERATING', 'VALIDATING', 'AWAITING_TRANSCRIPT'] },
      },
      orderBy: { createdAt: 'desc' },
    }),
  ]);

  if (readyCount > 0) return { enqueued: false as const, reason: 'already_exists' };
  if (existingJob) return { enqueued: false as const, reason: 'job_exists', job: existingJob };

  const lesson = await db.lesson.findUnique({
    where: { id: lessonId },
    select: {
      id: true,
      day: true,
      title: true,
      draft: true,
      live: true,
      content: true,
      module: { select: { courseId: true } },
      files: { orderBy: [{ position: 'asc' }, { createdAt: 'desc' }], take: 5 },
      courseResources: { orderBy: [{ position: 'asc' }, { createdAt: 'desc' }], take: 5 },
    },
  });
  if (!lesson) return { enqueued: false as const, reason: 'missing_lesson' };

  // 1. Prefer attached lesson PDF / document / image / video file
  const primaryFile = lesson.files.find(f => f.published) ?? lesson.files[0];
  if (primaryFile) {
    const bytes = await readStoredFile(primaryFile.objectKey);
    const sourceHash = sha256Hex(bytes ?? (primaryFile.extracted || `${primaryFile.id}:${primaryFile.updatedAt.toISOString()}`));
    const result = await enqueueLessonAssessmentJob({
      lessonId: lesson.id,
      contentId: primaryFile.id,
      sourceKind: 'FILE',
      sourceName: primaryFile.title || primaryFile.name,
      sourceHash,
      triggeredById: actorId ?? primaryFile.uploadedById ?? null,
    });
    return { enqueued: !result.skipped, job: result.job ?? null, existingAssessmentId: result.existingAssessmentId };
  }

  // 2. Next check CourseResource items attached directly to this lesson (file or YouTube video)
  const linkedResource = lesson.courseResources.find(r => r.objectKey || (r.kind === 'VIDEO' && r.url));
  if (linkedResource) {
    const bytes = linkedResource.objectKey ? await readStoredFile(linkedResource.objectKey) : null;
    const sourceHash = sha256Hex(bytes ?? linkedResource.url ?? linkedResource.id);
    const result = await enqueueLessonAssessmentJob({
      lessonId: lesson.id,
      contentId: linkedResource.id,
      sourceKind: linkedResource.kind === 'VIDEO' && linkedResource.url ? 'VIDEO_URL' : 'COURSE_RESOURCE',
      sourceName: linkedResource.title || linkedResource.fileName || lesson.title,
      sourceHash,
      triggeredById: actorId ?? null,
    });
    return { enqueued: !result.skipped, job: result.job ?? null, existingAssessmentId: result.existingAssessmentId };
  }

  // 3. Next check substantive lesson text blocks
  const textExtracted = extractLessonTextDetails(lesson);
  if (textExtracted.ok) {
    const result = await enqueueLessonAssessmentJob({
      lessonId: lesson.id,
      contentId: 'lesson:' + lesson.id,
      sourceKind: 'LESSON_TEXT',
      sourceName: `Day ${lesson.day} · ${lesson.title}`,
      sourceHash: textExtracted.sourceHash,
      triggeredById: actorId ?? null,
    });
    return { enqueued: !result.skipped, job: result.job ?? null, existingAssessmentId: result.existingAssessmentId };
  }

  // 4. Next check video section URLs inside structured lesson sections
  const liveParsed = sectionsSchema.safeParse(lesson.live);
  const draftParsed = sectionsSchema.safeParse(lesson.draft);
  const sections = liveParsed.success && liveParsed.data.length ? liveParsed.data : draftParsed.success ? draftParsed.data : [];
  const videoSec = sections.find(s => Boolean(s.url?.trim()));
  if (videoSec?.url) {
    const result = await enqueueLessonAssessmentJob({
      lessonId: lesson.id,
      contentId: 'section:' + videoSec.id,
      sourceKind: 'VIDEO_URL',
      sourceName: videoSec.title || lesson.title,
      sourceHash: sha256Hex(videoSec.url),
      triggeredById: actorId ?? null,
    });
    return { enqueued: !result.skipped, job: result.job ?? null, existingAssessmentId: result.existingAssessmentId };
  }

  // 5. Fallback for course-level uploaded PDFs when this is the course's first visible lesson
  const firstLesson = await db.lesson.findFirst({
    where: { module: { courseId: lesson.module.courseId }, visible: true },
    orderBy: [{ module: { position: 'asc' } }, { day: 'asc' }],
    select: { id: true },
  });
  if (firstLesson?.id === lesson.id) {
    const courseFile = await db.courseResource.findFirst({
      where: {
        courseId: lesson.module.courseId,
        lessonId: null,
        published: true,
        OR: [{ objectKey: { not: null } }, { kind: 'VIDEO', url: { not: '' } }],
      },
      orderBy: [{ position: 'asc' }, { createdAt: 'desc' }],
    });
    if (courseFile) {
      const bytes = courseFile.objectKey ? await readStoredFile(courseFile.objectKey) : null;
      const sourceHash = sha256Hex(bytes ?? courseFile.url ?? courseFile.id);
      const result = await enqueueLessonAssessmentJob({
        lessonId: lesson.id,
        contentId: courseFile.id,
        sourceKind: courseFile.kind === 'VIDEO' && courseFile.url ? 'VIDEO_URL' : 'COURSE_RESOURCE',
        sourceName: courseFile.title || courseFile.fileName || lesson.title,
        sourceHash,
        triggeredById: actorId ?? null,
      });
      return { enqueued: !result.skipped, job: result.job ?? null, existingAssessmentId: result.existingAssessmentId };
    }
  }

  return { enqueued: false as const, reason: 'no_source_content' };
}

export async function ensureCourseAssessmentsEnqueued(courseId: string, actorId?: string | null) {
  const lessons = await db.lesson.findMany({
    where: { module: { courseId }, visible: true },
    orderBy: [{ module: { position: 'asc' } }, { day: 'asc' }],
    select: { id: true },
  });
  let queued = 0;
  for (const lesson of lessons) {
    const res = await ensureLessonAssessmentEnqueued(lesson.id, actorId).catch(() => null);
    if (res?.enqueued) queued++;
  }
  return queued;
}

export async function ensureMissingAssessmentsForStudent(studentId: string) {
  const config = await getAutoAssessmentConfig();
  if (!config.enabled) return 0;
  const enrollments = await db.enrollment.findMany({
    where: {
      studentId,
      revokedAt: null,
      course: { published: true, archived: false, isSystemSeed: false, createdById: { not: null } },
    },
    select: { courseId: true },
  });
  let total = 0;
  for (const e of enrollments) {
    total += await ensureCourseAssessmentsEnqueued(e.courseId);
  }
  return total;
}

export async function backfillMissingAssessments() {
  const config = await getAutoAssessmentConfig();
  if (!config.enabled) return 0;
  const lessons = await db.lesson.findMany({
    where: {
      visible: true,
      module: { course: { published: true, archived: false, isSystemSeed: false, createdById: { not: null } } },
      quizzes: { none: { status: 'READY', archivedAt: null } },
      processingJobs: { none: { status: { in: ['PENDING', 'PROCESSING', 'EXTRACTING', 'GENERATING', 'VALIDATING', 'AWAITING_TRANSCRIPT'] } } },
    },
    select: { id: true },
    take: 40,
  });
  let total = 0;
  for (const l of lessons) {
    const res = await ensureLessonAssessmentEnqueued(l.id).catch(() => null);
    if (res?.enqueued) total++;
  }
  return total;
}

let activePump: Promise<void> | null = null;
let rerunRequested = false;
let pumpTimer: ReturnType<typeof setInterval> | null = null;
let workerStopped = false;

export function kickAssessmentWorker() {
  if (workerStopped || process.env.NODE_ENV === 'test') return;
  if (activePump) {
    rerunRequested = true;
    return;
  }
  activePump = (async () => {
    try {
      do {
        rerunRequested = false;
        await recoverInterruptedJobs();
        await runPendingJobsOnce({ limit: 5 });
      } while (rerunRequested && !workerStopped);
    } catch (err) {
      console.error(JSON.stringify({ event: 'assessment_worker_error', error: err instanceof Error ? err.message : 'unknown' }));
    } finally {
      activePump = null;
    }
  })();
}

export function startAssessmentWorkerLoop() {
  workerStopped = false;
  if (process.env.NODE_ENV === 'test' || pumpTimer) return;
  void recoverInterruptedJobs()
    .then(() => backfillMissingAssessments())
    .then(() => kickAssessmentWorker())
    .catch(err => {
      console.error(JSON.stringify({ event: 'assessment_startup_error', error: err instanceof Error ? err.message : 'unknown' }));
    });
  pumpTimer = setInterval(() => {
    if (!workerStopped) kickAssessmentWorker();
  }, 15_000);
  pumpTimer.unref();
}

export async function shutdownAssessmentWorker() {
  workerStopped = true;
  if (pumpTimer) {
    clearInterval(pumpTimer);
    pumpTimer = null;
  }
  if (activePump) {
    await Promise.race([activePump, new Promise(resolve => setTimeout(resolve, 3000))]);
  }
}
