import { Router, type Request, type Response } from 'express';
import rateLimit from 'express-rate-limit';
import { z } from 'zod';
import { actor, HttpError, body, canReview, courseScope, db, ensure, id, roles, route, studentScope, verifyLogin } from './core.js';
import { accessibleLesson, studentCourses } from './course-access.js';
import { pathState } from './studio-access.js';
import { sectionCategory, sectionsSchema } from '../shared/studio.js';
import { generateTutorResponse, aiProviderStatus, type TutorEvidence } from './ai-provider.js';
import { extractPdfText, readStoredFile } from './teaching-storage.js';
import { tutorVoice } from './tutor-voice.js';
import { tutorIntent } from './tutor-context.js';

export const tutor = Router();
tutor.use(verifyLogin, (_req, res, next) => {
  res.set('Cache-Control', 'private, no-store');
  next();
});
tutor.use('/voice', tutorVoice);
const student = roles('STUDENT');

tutor.get('/status', route((_req, res) => {
  res.json(aiProviderStatus());
}));

const stopWords = new Set([
  'what', 'why', 'how', 'is', 'the', 'an', 'a', 'of', 'explain', 'does', 'can', 'please',
  'and', 'this', 'with', 'about', 'are', 'in', 'to', 'for', 'on', 'tell', 'me', 'give',
]);

const tokens = (s: string) =>
  new Set((s.toLocaleLowerCase().match(/[\p{L}\p{M}\p{N}]+/gu) ?? []).filter(w => w.length > 1 && !stopWords.has(w)));

export function rank(passages: TutorEvidence[], question: string, current?: string): TutorEvidence[] {
  const words = tokens(question);
  const chunks = passages.flatMap(p =>
    p.text
      .split(/\n{2,}/)
      .flatMap(part => part.match(/[\s\S]{1,850}(?:\s|$)|[\s\S]{1,850}/g) ?? [])
      .map(text => ({ ...p, text: text.trim() }))
      .filter(p2 => p2.text.length > 0),
  );
  const scored = chunks
    .map(p => {
      const t = tokens(p.text + ' ' + p.source);
      const hits = [...words].filter(w => t.has(w)).length;
      const isCurrent = !!current && [current.toLowerCase(), 'document: ' + current.toLowerCase()].includes(p.source.toLowerCase());
      return { ...p, score: hits + (isCurrent ? 0.5 : 0) };
    })
    .filter(p => p.score > 0)
    .sort((a, b) => b.score - a.score);

  if (scored.length) return scored.slice(0, 5).map(({ source, kind, text }) => ({ source, kind, text }));
  // If user asks a broad overview question ("summarize this lesson"), fall back to current section + intro/theory
  const broad = /\b(summary|overview|this lesson|today|explain|example|hint|help|సారాంశం|పాఠం)\b/i.test(question);
  if (broad) {
    const priority = chunks.filter(c => c.source === current || /introduction|theory|summary|concepts|పరిచయం|సిద్ధాంతం/i.test(c.source));
    return (priority.length ? priority : chunks).slice(0, 3);
  }
  return [];
}

async function gatherLessonEvidence(userId: string, lessonId: string, language: 'en' | 'te', requestedSection?: string, includeCourseResources = true) {
  const lesson = await db.lesson.findUniqueOrThrow({
    where: { id: lessonId },
    include: { module: { include: { course: { select: { id: true, title: true } } } } },
  });

  const passages: TutorEvidence[] = [];
  let currentTitle = requestedSection;

  if (lesson.managed) {
    const state = await pathState(userId, lesson.id);
    const allowed = state.steps.filter(s => !s.locked && !['quiz', 'assignment'].includes(sectionCategory(s.kind)));
    currentTitle = allowed.find(s => s.id === requestedSection || s.title === requestedSection)?.title ?? requestedSection;
    const visibleRefs = allowed.flatMap(s => s.files.filter(f => f.visible));
    const files = visibleRefs.length
      ? await db.teachingFile.findMany({
          where: { lessonId: lesson.id, published: true, id: { in: visibleRefs.map(f => f.fileId) } },
          select: { id: true, title: true, name: true, extracted: true },
        })
      : [];

    for (const s of allowed) {
      const text = language === 'te' ? (s.te || s.en) : (s.en || s.te);
      if (text.trim()) passages.push({ source: s.title, kind: 'lesson_section', text });
    }
    for (const f of files) {
      if (f.extracted.trim()) {
        const refTitle = visibleRefs.find(v => v.fileId === f.id)?.title || f.title || f.name;
        passages.push({ source: 'Document: ' + refTitle, kind: 'teaching_file', text: f.extracted });
      }
    }
  } else {
    // Also check if live sections exist cleanly (excluding facultyNotes)
    const liveParsed = sectionsSchema.safeParse(lesson.live);
    if (liveParsed.success && liveParsed.data.length) {
      const allowed = liveParsed.data.filter(s => !['quiz', 'assignment'].includes(sectionCategory(s.kind)));
      currentTitle = allowed.find(s => s.id === requestedSection || s.title === requestedSection)?.title ?? requestedSection;
      for (const s of allowed) {
        const text = language === 'te' ? (s.te || s.en) : (s.en || s.te);
        if (text.trim()) passages.push({ source: s.title, kind: 'lesson_section', text });
      }
    } else {
      const c = (lesson.content ?? {}) as Record<string, unknown>;
      const fields: [string, string][] = [
        ['Introduction', language === 'te' ? 'introductionTe' : 'introduction'],
        ['Objectives', language === 'te' ? 'objectivesTe' : 'objectives'],
        ['Theory', language === 'te' ? 'theoryTe' : 'theoryEn'],
        ['Examples', language === 'te' ? 'examplesTe' : 'examples'],
        ['Practice Steps', language === 'te' ? 'stepsTe' : 'steps'],
        ['Demonstration', language === 'te' ? 'demonstrationTe' : 'demonstration'],
        ['Summary', language === 'te' ? 'summaryTe' : 'summary'],
      ];
      for (const [source, key] of fields) {
        const fallbackKey = key.endsWith('Te') ? key.slice(0, -2) : key;
        const value = c[key] ?? c[fallbackKey];
        if (Array.isArray(value)) passages.push({ source, kind: 'lesson_section', text: value.join('\n\n') });
        else if (typeof value === 'string' && value.trim()) passages.push({ source, kind: 'lesson_section', text: value });
      }
    }
    const files = await db.teachingFile.findMany({
      where: { lessonId: lesson.id, published: true, extracted: { not: '' } },
      select: { title: true, name: true, extracted: true },
    });
    for (const f of files) {
      passages.push({ source: 'Document: ' + (f.title || f.name), kind: 'teaching_file', text: f.extracted });
    }
  }

  const courseResources = includeCourseResources ? await db.courseResource.findMany({
    where: { courseId: lesson.module.courseId, published: true, OR: [{ lessonId: lesson.id }, { lessonId: null }] },
    select: { title: true, description: true },
  }) : [];
  for (const r of courseResources) {
    if (r.description.trim()) passages.push({ source: 'Resource: ' + r.title, kind: 'course_resource', text: r.description });
  }

  return { lesson, passages, currentTitle };
}

const pdfTextCache = new Map<string, Promise<string>>();

function cachedPdfText(key: string): Promise<string> {
  const cached = pdfTextCache.get(key);
  if (cached) return cached;
  if (pdfTextCache.size >= 24) pdfTextCache.delete(pdfTextCache.keys().next().value!);
  const result = (async () => {
    try {
      const bytes = await readStoredFile(key);
      if (!bytes) throw new Error('Course PDF is unavailable');
      return (await extractPdfText(bytes, 60)).slice(0, 60_000);
    } catch (error) {
      pdfTextCache.delete(key);
      console.warn('Tutor course PDF extraction failed', error instanceof Error ? error.name : 'UnknownError');
      return '';
    }
  })();
  pdfTextCache.set(key, result);
  return result;
}

async function courseContext(userId: string, courseId: string, weekId?: string) {
  const [course] = await studentCourses(userId, courseId);
  ensure(course, 404, 'Course unavailable');
  const week = weekId ? course.modules.find(module => module.id === weekId) : undefined;
  ensure(!weekId || week, 404, 'Week unavailable for this course');
  ensure(!week?.access.locked, 423, week?.access.condition ?? 'This week is locked');
  return { course, week };
}

async function gatherCourseEvidence(userId: string, { course, week }: Awaited<ReturnType<typeof courseContext>>, language: 'en' | 'te', question: string, document: boolean) {
  const courseId = course.id;
  const openLessons = (week ? [week] : course.modules).flatMap(module => module.lessons.filter(lesson => !lesson.access.locked));
  const words = tokens(question);
  const relevance = (text: string) => [...tokens(text)].filter(word => words.has(word)).length;
  const resources = await db.courseResource.findMany({
    where: { courseId, published: true, OR: [{ lessonId: null }, { lessonId: { in: openLessons.map(lesson => lesson.id) } }] },
    select: { title: true, description: true, lessonId: true, objectKey: true, bytes: true, mime: true, extractedText: true },
    orderBy: { position: 'asc' },
    take: 30,
  });
  const documents: TutorEvidence[] = [];
  const pdfs = resources.filter(resource => !resource.lessonId && resource.objectKey && resource.mime === 'application/pdf'
    && (resource.extractedText || (resource.bytes > 0 && resource.bytes <= 12 * 1024 * 1024)))
    .sort((a, b) => relevance(b.title + ' ' + b.description) - relevance(a.title + ' ' + a.description))
    .slice(0, 4);
  for (const pdf of pdfs) {
    const text = pdf.extractedText || await cachedPdfText(pdf.objectKey!);
    if (text.trim()) documents.push({ source: 'Document: ' + pdf.title, kind: 'course_resource', text });
  }
  for (const resource of resources) {
    if (resource.description.trim()) documents.push({ source: 'Resource: ' + resource.title, kind: 'course_resource', text: resource.description });
  }

  const candidates = [...openLessons].sort((a, b) => relevance(b.title) - relevance(a.title)).slice(0, 6);
  const lessonEvidence: TutorEvidence[] = [];
  for (const candidate of candidates) {
    const { passages } = await gatherLessonEvidence(userId, candidate.id, language, undefined, false);
    lessonEvidence.push(...passages.map(p => ({ ...p, source: 'Day ' + candidate.day + ' · ' + candidate.title + ' · ' + p.source })));
  }
  const passages = [...documents, ...lessonEvidence];
  const documentsOnly = document ? passages.filter(p => p.source.includes('Document: ')) : [];
  const ranked = rank(documentsOnly.length ? documentsOnly : passages, question);
  const overview = {
    source: 'Course overview: ' + course.title,
    kind: 'course_resource' as const,
    text: [course.title, course.description, course.objectives, week ? `Selected week ${week.position}: ${week.title}` : 'Duration: ' + course.duration + ' days',
      'Available lessons: ' + openLessons.map(lesson => 'Day ' + lesson.day + ' ' + lesson.title).join('; ')].join('\n').slice(0, 1600),
  };
  // Keep reference excerpts available for broad and cross-language questions.
  const evidence = ranked.length ? ranked : (documentsOnly.length ? documentsOnly : passages).slice(0, 4).map(p => ({ ...p, text: p.text.slice(0, 850) }));
  return { course, week, evidence: [overview, ...evidence] };
}

const limiter = rateLimit({
  windowMs: 60_000,
  limit: 15,
  keyGenerator: (_req, res) => actor(res).id,
  message: { error: 'Please wait a minute before sending another tutor question.' },
});

const dailyLimit = Math.max(1, Math.floor(Number(process.env.TUTOR_DAILY_LIMIT) || 80));
const dailyLimiter = rateLimit({
  windowMs: 86_400_000,
  limit: dailyLimit,
  keyGenerator: (_req, res) => actor(res).id,
  message: { error: 'Daily AI Tutor question limit reached. Please continue tomorrow or ask faculty.' },
});

async function enforceDailyQuota(studentId: string) {
  const since = new Date(Date.now() - 86_400_000);
  const count = await db.tutorMessage.count({
    where: { role: 'user', createdAt: { gte: since }, thread: { studentId } },
  });
  ensure(count < dailyLimit, 429, 'Daily AI Tutor question limit reached. Please continue tomorrow or ask faculty.');
}

tutor.get('/threads', student, route(async (req, res) => {
  const lessonId = id.optional().parse(req.query.lessonId);
  const courseId = id.optional().parse(req.query.courseId);
  const weekId = id.optional().parse(req.query.weekId);
  const user = actor(res);
  ensure(!weekId || courseId, 400, 'Select a course for this week');
  if (courseId) await courseContext(user.id, courseId, weekId);
  if (lessonId) await accessibleLesson(user, lessonId);
  const threads = await db.tutorThread.findMany({
    where: { studentId: user.id, ...(courseId && { course: courseScope(user) }), courseId: courseId ?? (lessonId ? undefined : null), lessonId: lessonId ?? null,
      ...(courseId && !lessonId && { sectionKey: weekId ?? '' }) },
    include: {
      lesson: { select: { id: true, day: true, title: true, module: { select: { position: true, courseId: true } } } },
      messages: { orderBy: [{ createdAt: 'desc' }, { id: 'desc' }], take: 80 },
    },
    orderBy: { updatedAt: 'desc' },
    take: 25,
  });
  res.json(threads.map(thread => ({ ...thread, messages: thread.messages.reverse() })));
}));

tutor.delete('/threads/:id', student, route(async (req, res) => {
  const result = await db.tutorThread.deleteMany({ where: { id: id.parse(req.params.id), studentId: actor(res).id } });
  ensure(result.count, 404, 'Conversation unavailable');
  res.status(204).end();
}));

tutor.get('/lessons/:id/threads', student, route(async (req, res) => {
  await accessibleLesson(actor(res), req.params.id);
  const threads = await db.tutorThread.findMany({
    where: { lessonId: req.params.id, studentId: actor(res).id },
    include: { messages: { orderBy: [{ createdAt: 'desc' }, { id: 'desc' }], take: 80 } },
    orderBy: { updatedAt: 'desc' },
    take: 20,
  });
  res.json(threads.map(thread => ({ ...thread, messages: thread.messages.reverse() })));
}));

const askInput = z.object({
  courseId: id.optional(),
  weekId: id.optional(),
  lessonId: id.optional(),
  question: z.string().trim().min(2).max(1800).optional(),
  language: z.enum(['en', 'te']).default('en'),
  section: z.string().max(180).optional(),
  threadId: id.optional(),
  mode: z.enum(['learning', 'conversation']).default('learning'),
  grounding: z.enum(['auto', 'course']).optional(),
  regenerate: z.boolean().optional(),
}).refine(value => value.regenerate ? Boolean(value.threadId) : Boolean(value.question), 'Enter a question or select a conversation to regenerate');

async function handleAsk(user: ReturnType<typeof actor>, input: z.infer<typeof askInput>,
  signal: AbortSignal, onDelta?: (text: string) => void) {
  const userId = user.id;
  await enforceDailyQuota(userId);
  ensure(!input.weekId || input.courseId || input.lessonId, 400, 'Select a course for this week.');
  const lesson = input.lessonId ? await accessibleLesson(user, input.lessonId) : undefined;
  ensure(!lesson || !input.courseId || input.courseId === lesson.module.courseId, 404, 'Lesson unavailable');
  ensure(!lesson || !input.weekId || input.weekId === lesson.moduleId, 404, 'Lesson unavailable for this week');
  const courseId = lesson?.module.courseId ?? input.courseId;
  const selected = courseId && !lesson ? await courseContext(userId, courseId, input.weekId) : undefined;
  const thread = input.threadId ? await db.tutorThread.findFirst({
    where: { id: input.threadId, studentId: userId, courseId: courseId ?? null, lessonId: lesson?.id ?? null,
      ...(!lesson && { sectionKey: selected?.week?.id ?? '' }) },
    include: { messages: { orderBy: [{ createdAt: 'desc' }, { id: 'desc' }], take: 10 } },
  }) : undefined;
  ensure(!input.threadId || thread, 404, 'Conversation unavailable');

  const [lastReply, lastQuestion] = thread?.messages ?? [];
  if (input.regenerate) {
    ensure(lastReply?.role === 'assistant' && lastQuestion?.role === 'user', 400, 'There is no response to regenerate.');
  }
  const question = input.regenerate ? lastQuestion.text : input.question!;
  const history = (thread?.messages ?? []).slice(input.regenerate ? 2 : 0);
  const previousQuestion = history.find(message => message.role === 'user')?.text;
  const previousReply = history.find(message => message.role === 'assistant');
  const course = selected?.course;
  const topics = [
    lesson?.title, course?.title, selected?.week?.title,
    ...(course?.modules ?? []).filter(module => !module.access.locked)
      .flatMap(module => module.lessons.filter(item => !item.access.locked).map(item => item.title)),
  ].filter((value): value is string => Boolean(value));
  const routing = tutorIntent(question, {
    selected: Boolean(courseId), topics, previousQuestion,
    previouslyGrounded: Array.isArray(previousReply?.citations) && previousReply.citations.length > 0,
    grounding: input.grounding ?? (courseId ? 'course' : 'auto'),
  });

  let section = lesson ? 'Lesson Overview' : selected?.week ? 'Week ' + selected.week.position + ' · ' + selected.week.title : 'Course Overview';
  let evidence: TutorEvidence[] = [];
  let courseName = course?.title;
  if (routing.retrieve && lesson) {
    const result = await gatherLessonEvidence(userId, lesson.id, input.language, input.section);
    courseName = result.lesson.module.course.title;
    section = result.currentTitle ?? section;
    const documents = routing.intent === 'document' ? result.passages.filter(p => p.kind === 'teaching_file') : [];
    evidence = rank(documents.length ? documents : result.passages, routing.query, result.currentTitle);
    if (!evidence.length && documents.length) evidence = documents.slice(0, 3).map(p => ({ ...p, text: p.text.slice(0, 850) }));
  } else if (routing.retrieve && selected) {
    const result = await gatherCourseEvidence(userId, selected, input.language, routing.query, routing.intent === 'document');
    evidence = result.evidence;
  }
  const context = courseId ? {
    courseId, courseName, weekId: lesson?.moduleId ?? selected?.week?.id,
    weekNumber: lesson?.module.position ?? selected?.week?.position,
    dayNumber: lesson?.day, lessonId: lesson?.id, lessonTitle: lesson?.title, section, language: input.language,
  } : undefined;
  const response = await generateTutorResponse({
    ...(routing.retrieve && context),
    currentSection: routing.retrieve ? section : undefined,
    language: input.language, question, evidence, mode: input.mode, intent: routing.intent,
    history: history.reverse().map(message => ({ role: message.role as 'user' | 'assistant', text: message.text.slice(0, 2400) })),
    signal, onDelta,
  });
  signal.throwIfAborted();

  const reply = { ...response, needsContext: false, context, intent: routing.intent };
  if (!response.configured) return { ...reply, threadId: null };

  const threadId = await db.$transaction(async tx => {
    signal.throwIfAborted();
    const userTime = new Date(Math.max(Date.now(), (thread?.updatedAt.getTime() ?? 0) + 1));
    const replyTime = new Date(userTime.getTime() + 1);
    const target = thread ?? await tx.tutorThread.create({
      data: { studentId: userId, courseId, lessonId: lesson?.id,
        language: input.language, sectionKey: lesson ? input.section ?? '' : selected?.week?.id ?? '',
        title: question.slice(0, 72), updatedAt: replyTime },
    });
    if (thread) {
      const updated = await tx.tutorThread.updateMany({
        where: { id: target.id, updatedAt: thread.updatedAt },
        data: { updatedAt: replyTime, language: input.language },
      });
      ensure(updated.count, 409, 'This conversation changed in another request. Refresh it and try again.');
    }
    const data = { text: response.answer, language: input.language, citations: response.citations, provider: response.provider };
    if (input.regenerate) {
      await tx.tutorMessage.update({ where: { id: lastReply.id }, data });
    } else {
      await tx.tutorMessage.create({ data: { threadId: target.id, role: 'user', text: question, language: input.language, createdAt: userTime } });
      await tx.tutorMessage.create({ data: { ...data, threadId: target.id, role: 'assistant', createdAt: replyTime } });
    }
    return target.id;
  });
  return { ...reply, threadId, replacedMessageId: input.regenerate ? lastReply.id : undefined };
}

async function ask(req: Request, res: Response, lessonId?: string) {
  const input = askInput.parse({ ...req.body, ...(lessonId && { lessonId }) });
  const abort = new AbortController();
  const disconnect = () => { if (!res.writableEnded) abort.abort(); };
  res.once('close', disconnect);
  const stream = (req.get('Accept') ?? '').includes('text/event-stream');
  const emit = (payload: unknown) => {
    if (abort.signal.aborted) return;
    if (!res.headersSent) {
      res.set({ 'Content-Type': 'text/event-stream; charset=utf-8', 'Cache-Control': 'private, no-store, no-transform', 'X-Accel-Buffering': 'no' });
      res.flushHeaders();
    }
    res.write('data: ' + JSON.stringify(payload) + '\n\n');
  };
  try {
    const reply = await handleAsk(actor(res), input, abort.signal, stream ? text => emit({ delta: text }) : undefined);
    if (abort.signal.aborted) return;
    if (stream) { emit({ reply }); res.end(); }
    else res.json(reply);
  } catch (error) {
    if (abort.signal.aborted) return;
    if (!res.headersSent) throw error;
    emit({ error: error instanceof HttpError ? error.message : 'The response was interrupted. Please try again.' });
    res.end();
  } finally {
    res.off('close', disconnect);
  }
}

tutor.post('/ask', student, limiter, dailyLimiter, route((req, res) => ask(req, res)));
tutor.post('/lessons/:id/ask', student, limiter, dailyLimiter, route((req, res) => ask(req, res, id.parse(req.params.id))));

tutor.get('/doubts', route(async (req, res) => {
  const user = actor(res);
  const q = z.object({
    courseId: id.optional(),
    moduleId: id.optional(),
    lessonId: id.optional(),
    studentId: id.optional(),
    week: z.coerce.number().int().min(1).max(200).optional(),
    day: z.coerce.number().int().min(1).max(730).optional(),
    status: z.enum(['OPEN', 'ANSWERED', 'RESOLVED']).optional(),
  }).parse(req.query);

  const questions = await db.facultyDoubt.findMany({
    where: {
      studentId: user.roleName === 'STUDENT' ? user.id : q.studentId,
      lessonId: q.lessonId,
      status: q.status,
      lesson: {
        day: q.day,
        moduleId: q.moduleId,
        module: {
          position: q.week,
          courseId: q.courseId,
          course: courseScope(user),
        },
      },
    },
    include: {
      lesson: { select: { id: true, title: true, day: true, module: { select: { id: true, courseId: true, position: true, title: true } } } },
      student: { select: { user: { select: { id: true, name: true, email: true } } } },
      replies: { include: { author: { select: { id: true, name: true, roleName: true } } }, orderBy: { createdAt: 'asc' } },
    },
    orderBy: { updatedAt: 'desc' },
  });

  if (user.roleName !== 'FACULTY') {
    res.json(questions);
    return;
  }
  const assigned = await db.enrollment.findMany({ where: studentScope(user), select: { courseId: true, studentId: true } });
  res.json(questions.filter(item => assigned.some(e => e.courseId === item.lesson.module.courseId && e.studentId === item.studentId)));
}));

tutor.post('/lessons/:id/doubts', student, route(async (req, res) => {
  const user = actor(res);
  const lesson = await accessibleLesson(user, id.parse(req.params.id));
  const input = z.object({
    title: z.string().trim().max(180).optional(),
    sectionKey: z.string().max(80).optional(),
    question: body,
  }).parse(req.body);

  const item = await db.$transaction(async tx => {
    const created = await tx.facultyDoubt.create({
      data: {
        lessonId: lesson.id,
        courseId: lesson.module.courseId,
        studentId: user.id,
        title: input.title || lesson.title,
        sectionKey: input.sectionKey ?? '',
        question: input.question,
        status: 'OPEN',
        replies: { create: { authorId: user.id, body: input.question } },
      },
      include: {
        lesson: { select: { id: true, title: true, day: true, module: { select: { id: true, courseId: true, position: true, title: true } } } },
        replies: { include: { author: { select: { id: true, name: true, roleName: true } } }, orderBy: { createdAt: 'asc' } },
      },
    });

    const enrollment = await tx.enrollment.findUnique({
      where: { courseId_studentId: { courseId: lesson.module.courseId, studentId: user.id } },
      select: { facultyId: true },
    });
    const admins = await tx.user.findMany({ where: { roleName: 'ADMIN', active: true }, select: { id: true } });
    const recipients = new Set(admins.map(a => a.id));
    if (enrollment?.facultyId) recipients.add(enrollment.facultyId);
    if (recipients.size) {
      await tx.notification.createMany({
        data: [...recipients].map(userId => ({
          userId,
          message: `New student question from ${user.name} on Day ${lesson.day} · ${lesson.title}`,
        })),
      });
    }
    return created;
  });
  res.status(201).json(item);
}));

tutor.post('/doubts/:id/replies', route(async (req, res) => {
  const user = actor(res);
  const { body: replyBody, status } = z.object({
    body: body,
    status: z.enum(['OPEN', 'ANSWERED', 'RESOLVED']).optional(),
  }).parse(req.body);

  const item = await db.facultyDoubt.findFirst({
    where: { id: id.parse(req.params.id), lesson: { module: { course: courseScope(user) } } },
    include: { lesson: { include: { module: true } } },
  });
  ensure(item, 404, 'Question unavailable');
  if (user.roleName === 'STUDENT') {
    ensure(item.studentId === user.id, 403, 'You can only reply to your own question.');
  } else {
    await canReview(user, item.studentId, item.lesson.module.courseId);
  }

  const nextStatus = user.roleName === 'STUDENT' ? 'OPEN' : (status ?? 'ANSWERED');
  const updated = await db.$transaction(async tx => {
    await tx.facultyDoubtReply.create({ data: { doubtId: item.id, authorId: user.id, body: replyBody } });
    const record = await tx.facultyDoubt.update({
      where: { id: item.id },
      data: {
        status: nextStatus,
        ...(user.roleName !== 'STUDENT' ? { reply: replyBody, answeredBy: user.id } : {}),
      },
      include: { replies: { include: { author: { select: { id: true, name: true, roleName: true } } }, orderBy: { createdAt: 'asc' } } },
    });
    if (user.roleName !== 'STUDENT') {
      await tx.notification.create({
        data: { userId: item.studentId, message: 'Faculty replied to your question about ' + item.lesson.title },
      });
    } else {
      const enrollment = await tx.enrollment.findUnique({
        where: { courseId_studentId: { courseId: item.lesson.module.courseId, studentId: item.studentId } },
        select: { facultyId: true },
      });
      if (enrollment?.facultyId) {
        await tx.notification.create({
          data: { userId: enrollment.facultyId, message: `${user.name} added a follow-up on Day ${item.lesson.day} · ${item.lesson.title}` },
        });
      }
    }
    return record;
  });
  res.status(201).json(updated);
}));

tutor.put('/doubts/:id', roles('ADMIN', 'FACULTY'), route(async (req, res) => {
  const user = actor(res);
  const { reply, status } = z.object({
    reply: body,
    status: z.enum(['ANSWERED', 'RESOLVED']).optional(),
  }).parse(req.body);
  const item = await db.facultyDoubt.findFirst({
    where: { id: id.parse(req.params.id), lesson: { module: { course: courseScope(user) } } },
    include: { lesson: { include: { module: true } } },
  });
  ensure(item, 404, 'Question unavailable');
  await canReview(user, item.studentId, item.lesson.module.courseId);
  await db.$transaction([
    db.facultyDoubt.update({ where: { id: item.id }, data: { reply, answeredBy: user.id, status: status ?? 'ANSWERED' } }),
    db.facultyDoubtReply.create({ data: { doubtId: item.id, authorId: user.id, body: reply } }),
    db.notification.create({ data: { userId: item.studentId, message: 'Faculty replied to your question about ' + item.lesson.title } }),
  ]);
  res.status(204).end();
}));
