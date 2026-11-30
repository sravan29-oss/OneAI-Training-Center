import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { once } from 'node:events';
import { createServer } from 'node:http';
import test from 'node:test';
import bcrypt from 'bcryptjs';
import PDFDocument from 'pdfkit';
import 'dotenv/config';
import { assessSectionReadiness, legacyContentToSections, videoSource, type Section } from '../shared/studio.js';
import { curriculum } from '../prisma/lessons/index.js';

function makeValidPdfBuffer(text: string): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const doc = new PDFDocument();
    const chunks: Buffer[] = [];
    doc.on('data', (chunk: Buffer) => chunks.push(chunk));
    doc.on('end', () => resolve(Buffer.concat(chunks)));
    doc.on('error', reject);
    doc.fontSize(14).text(text);
    doc.end();
  });
}

test('studio helpers validate video sources, convert legacy lessons safely, and check readiness', () => {
  assert.equal(videoSource('https://www.youtube.com/watch?v=dQw4w9WgXcQ')?.type, 'youtube');
  assert.equal(videoSource('https://youtu.be/dQw4w9WgXcQ')?.url, 'https://www.youtube-nocookie.com/embed/dQw4w9WgXcQ');
  assert.equal(videoSource('https://www.youtube.com/playlist?list=PL1234567890abcdef')?.type, 'youtube_playlist');
  assert.equal(videoSource('https://cdn.example.com/lecture.mp4')?.type, 'direct');
  assert.equal(videoSource('http://youtube.com/watch?v=dQw4w9WgXcQ'), null);
  assert.equal(videoSource('javascript:alert(1)'), null);

  const day1 = curriculum[0];
  const converted = legacyContentToSections('one-ai-day-1', day1.content, { hasAssignments: true, hasQuizzes: true });
  assert.ok(converted.length >= 10);
  const serialized = JSON.stringify(converted);
  assert.equal(serialized.includes(day1.content.facultyNotes), false, 'facultyNotes must never be converted into student sections');
  assert.equal(assessSectionReadiness(converted, 1, 1).ready, true);

  const placeholder: Section = {
    id: '11111111-1111-4111-8111-111111111111',
    kind: 'English theory',
    title: 'English theory',
    en: 'TODO placeholder text',
    te: '',
    required: true,
    url: '',
    duration: 0,
    files: [],
    approval: false,
    minMarks: 0,
    aiGenerated: false,
  };
  assert.equal(assessSectionReadiness([placeholder], 0, 0).ready, false);
});

test('full studio workflow: course builder, uploads, PDF viewer links, video confirmation, sequential locks, AI tutor RAG, and faculty doubts', { skip: !process.env.TEST_DATABASE_URL }, async t => {
  process.env.NODE_ENV = 'test';
  process.env.DATABASE_URL = process.env.TEST_DATABASE_URL;
  process.env.JWT_SECRET = randomBytes(48).toString('hex');
  delete process.env.TUTOR_API_KEY;
  delete process.env.OPENAI_API_KEY;
  delete process.env.GEMINI_API_KEY;

  const { app } = await import('../server/index.js');
  const { db } = await import('../server/core.js');
  const server = app.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const address = server.address();
  assert.ok(address && typeof address !== 'string');
  const base = 'http://127.0.0.1:' + address.port + '/api';
  const prefix = 'studio-' + randomBytes(6).toString('hex');
  const password = randomBytes(18).toString('hex');
  const passwordHash = await bcrypt.hash(password, 12);
  let createdCourseId = '';
  let nextCourseId = '';

  t.after(async () => {
    server.close();
    const users = await db.user.findMany({ where: { email: { startsWith: prefix } }, select: { id: true } });
    await db.$transaction([
      db.auditLog.deleteMany({ where: { actorId: { in: users.map(u => u.id) } } }),
      db.contentApproval.deleteMany({ where: { actorId: { in: users.map(u => u.id) } } }),
      db.user.deleteMany({ where: { email: { startsWith: prefix } } }),
    ]);
    if (nextCourseId) await db.course.deleteMany({ where: { id: nextCourseId } });
    if (createdCourseId) await db.course.deleteMany({ where: { id: createdCourseId } });
    await db.$disconnect();
  });

  async function req(path: string, expected: number, options: { method?: string; data?: unknown; token?: string } = {}) {
    const headers = new Headers();
    if (options.token) headers.set('Authorization', 'Bearer ' + options.token);
    if (options.data && !(options.data instanceof FormData)) headers.set('Content-Type', 'application/json');
    const resp = await fetch(base + path, {
      method: options.method ?? 'GET',
      headers,
      body: options.data instanceof FormData ? options.data : options.data !== undefined ? JSON.stringify(options.data) : undefined,
      redirect: 'manual',
    });
    const ct = resp.headers.get('Content-Type') ?? '';
    const data = ct.includes('application/json') ? await resp.json() : Buffer.from(await resp.arrayBuffer());
    assert.equal(resp.status, expected, `${path} expected ${expected} got ${resp.status}: ${ct.includes('json') ? JSON.stringify(data) : ct}`);
    return { data, headers: resp.headers };
  }

  const adminUser = await db.user.create({ data: { name: 'Studio Admin', email: prefix + '-admin@example.invalid', roleName: 'ADMIN', passwordHash } });
  const facultyUser = await db.user.create({ data: { name: 'Studio Faculty', email: prefix + '-faculty@example.invalid', roleName: 'FACULTY', passwordHash, faculty: { create: {} } } });
  const studentA = await db.user.create({ data: { name: 'Studio Student A', email: prefix + '-sa@example.invalid', roleName: 'STUDENT', passwordHash, student: { create: {} } } });
  const studentB = await db.user.create({ data: { name: 'Studio Student B', email: prefix + '-sb@example.invalid', roleName: 'STUDENT', passwordHash, student: { create: {} } } });

  const adminToken = (await req('/auth/login', 200, { method: 'POST', data: { email: adminUser.email, password, role: 'ADMIN' } })).data.accessToken;
  const facultyToken = (await req('/auth/login', 200, { method: 'POST', data: { email: facultyUser.email, password, role: 'FACULTY' } })).data.accessToken;
  const studentAToken = (await req('/auth/login', 200, { method: 'POST', data: { email: studentA.email, password, role: 'STUDENT' } })).data.accessToken;
  const studentBToken = (await req('/auth/login', 200, { method: 'POST', data: { email: studentB.email, password, role: 'STUDENT' } })).data.accessToken;

  // 1. Course builder + draft-by-default + publish validation + module reordering
  const course = (await req('/staff/courses', 201, {
    method: 'POST',
    token: adminToken,
    data: {
      title: 'Studio Sequential Course',
      slug: prefix + '-course',
      description: 'Sequential full-stack verification course',
      category: 'AI Engineering',
      level: 'Intermediate',
      languages: 'English, Telugu',
      objectives: 'Master supervised learning and neural workflows.',
      duration: 14,
      published: true, // backend must enforce DRAFT regardless of initial flag
      strictDays: true,
      releaseMode: 'OPEN',
    },
  })).data;
  createdCourseId = course.id;
  assert.equal(course.published, false);
  assert.equal(course.createdById, adminUser.id);
  assert.equal(course.isSystemSeed, false);

  // Draft courses and system-seeded demo courses must never appear publicly
  const publicBefore = (await req('/courses', 200)).data as { id: string; slug: string }[];
  assert.equal(publicBefore.some(c => c.slug === 'complete-ai-training'), false);
  assert.equal(publicBefore.some(c => c.id === course.id), false);

  // Course thumbnail upload validation, draft preview protection, and public serving
  const pngBytes = Buffer.from(
    'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=',
    'base64',
  );
  const badThumbForm = new FormData();
  badThumbForm.set('file', new Blob(['not-an-image'], { type: 'image/png' }), 'fake.png');
  await req('/studio/courses/' + course.id + '/thumbnail', 400, { method: 'POST', token: adminToken, data: badThumbForm });

  const thumbForm = new FormData();
  thumbForm.set('file', new Blob([pngBytes], { type: 'image/png' }), 'cover.png');
  await req('/studio/courses/' + course.id + '/thumbnail', 403, { method: 'POST', token: facultyToken, data: thumbForm });
  const thumbUploaded = (await req('/studio/courses/' + course.id + '/thumbnail', 200, { method: 'POST', token: adminToken, data: thumbForm })).data as { thumbnail: string };
  assert.match(thumbUploaded.thumbnail, new RegExp('^/api/studio/courses/' + course.id + '/thumbnail\\?v='));

  // Draft thumbnail loads for Admin preview, but returns 404 publicly until published
  const draftPreview = await req('/studio/courses/' + course.id + '/thumbnail/preview', 200, { token: adminToken });
  assert.equal(draftPreview.headers.get('content-type'), 'image/png');
  await req(thumbUploaded.thumbnail.replace(/^\/api/, ''), 404);

  // Workflow lifecycle: DRAFT -> REVIEW -> PUBLISHED
  const reviewedCourse = (await req('/staff/courses/' + course.id, 200, { method: 'PATCH', token: adminToken, data: { status: 'REVIEW' } })).data;
  assert.equal(reviewedCourse.status, 'REVIEW');
  assert.equal(reviewedCourse.published, false);
  assert.equal((await req('/courses', 200)).data.some((c: { id: string }) => c.id === course.id), false);
  await req('/staff/courses/' + course.id, 200, { method: 'PATCH', token: adminToken, data: { status: 'DRAFT' } });

  // Cannot publish empty course before adding published lessons or resources
  await req('/staff/courses/' + course.id, 400, { method: 'PATCH', token: adminToken, data: { published: true } });

  await req('/staff/courses/' + course.id + '/faculty', 204, { method: 'POST', token: adminToken, data: { facultyId: facultyUser.id } });
  await req('/staff/enrollments', 200, { method: 'POST', token: adminToken, data: { courseId: course.id, studentId: studentA.id, facultyId: facultyUser.id } });

  const mod2 = (await req('/staff/courses/' + course.id + '/modules', 201, { method: 'POST', token: adminToken, data: { title: 'Week 2', position: 2 } })).data;
  const mod1 = (await req('/staff/courses/' + course.id + '/modules', 201, { method: 'POST', token: adminToken, data: { title: 'Week 1', position: 1 } })).data;
  await req('/studio/courses/' + course.id + '/modules/reorder', 204, { method: 'POST', token: adminToken, data: { moduleIds: [mod1.id, mod2.id] } });

  const day1 = (await req('/studio/modules/' + mod1.id + '/days', 201, { method: 'POST', token: facultyToken, data: { title: 'Foundations of Perceptron', day: 1, aiGenerated: true } })).data;
  const day2 = (await req('/studio/modules/' + mod1.id + '/days', 201, { method: 'POST', token: facultyToken, data: { title: 'Gradient Descent Lab', day: 2 } })).data;
  assert.equal(day1.visible, false);

  // 2. Spoofed PDF rejected, real PDF uploaded, renamed, replaced
  const badForm = new FormData();
  badForm.set('file', new Blob(['<script>alert(1)</script>']), 'evil.pdf');
  await req('/studio/lessons/' + day1.id + '/files', 400, { method: 'POST', token: facultyToken, data: badForm });

  const pdfBytes = await makeValidPdfBuffer('Perceptron weights multiply inputs and add a bias before activation.');
  const pdfForm = new FormData();
  pdfForm.set('file', new Blob([Uint8Array.from(pdfBytes)], { type: 'application/pdf' }), 'day1-notes.pdf');
  pdfForm.set('title', 'Day 1 Perceptron Notes');
  pdfForm.set('language', 'Both');
  const uploadedPdf = (await req('/studio/lessons/' + day1.id + '/files', 201, { method: 'POST', token: facultyToken, data: pdfForm })).data;
  assert.equal(uploadedPdf.mime, 'application/pdf');

  await req('/studio/files/' + uploadedPdf.id, 200, { method: 'PATCH', token: facultyToken, data: { title: 'Day 1 Perceptron Study Guide' } });
  const pdfBytesV2 = await makeValidPdfBuffer('Perceptron updated guide: weights w, input x, bias b, activation threshold.');
  const replaceForm = new FormData();
  replaceForm.set('file', new Blob([Uint8Array.from(pdfBytesV2)], { type: 'application/pdf' }), 'day1-notes-v2.pdf');
  await req('/studio/files/' + uploadedPdf.id + '/replace', 200, { method: 'POST', token: facultyToken, data: replaceForm });

  // 3. Quiz & Assignment creation on Day 1
  const quiz = (await req('/staff/lessons/' + day1.id + '/quizzes', 201, {
    method: 'POST',
    token: facultyToken,
    data: {
      title: 'Day 1 Check',
      durationSeconds: 300,
      passPercent: 70,
      maxAttempts: 3,
      required: true,
      questions: [
        { text: 'What does a perceptron combine with weights?', explanation: 'Inputs and bias.', difficulty: 'FOUNDATION', options: ['Inputs and bias', 'Only images'], correct: 0 },
        { text: 'What applies the threshold?', explanation: 'Activation function.', difficulty: 'FOUNDATION', options: ['Database', 'Activation function'], correct: 1 },
      ],
    },
  })).data;
  const assignment = (await req('/staff/lessons/' + day1.id + '/assignments', 201, {
    method: 'POST',
    token: facultyToken,
    data: { title: 'Day 1 Lab Assignment', instructions: 'Compute perceptron output for x1=1, x2=0.', maxMarks: 100, dueAt: null },
  })).data;

  // 4. Author sections + verify publishing workflow guards (cannot publish before REVIEW -> APPROVED)
  const secIds = {
    theory: '11111111-1111-4111-8111-111111111101',
    video: '11111111-1111-4111-8111-111111111102',
    pdf: '11111111-1111-4111-8111-111111111103',
    practice: '11111111-1111-4111-8111-111111111104',
    quiz: '11111111-1111-4111-8111-111111111105',
    assignment: '11111111-1111-4111-8111-111111111106',
  };
  const day1Sections: Section[] = [
    { id: secIds.theory, kind: 'English theory', title: 'Perceptron Theory', en: 'A perceptron multiplies inputs by weights and adds bias.', te: 'పెర్సెప్ట్రాన్ ఇన్‌పుట్‌లను బరువులతో గుణిస్తుంది.', required: true, url: '', duration: 0, files: [], approval: false, minMarks: 0, aiGenerated: true },
    { id: secIds.video, kind: 'Video lecture', title: 'Video Lecture', en: 'Watch perceptron walkthrough.', te: 'వీడియో చూడండి.', required: true, url: 'https://www.youtube.com/watch?v=dQw4w9WgXcQ', duration: 180, files: [], approval: false, minMarks: 0, aiGenerated: false },
    { id: secIds.pdf, kind: 'PDF notes', title: 'PDF Notes', en: 'Read the attached study guide.', te: 'PDF నోట్స్ చదవండి.', required: true, url: '', duration: 0, files: [{ fileId: uploadedPdf.id, title: 'Day 1 Perceptron Study Guide', description: '', language: 'Both', download: true, visible: true }], approval: false, minMarks: 0, aiGenerated: false },
    { id: secIds.practice, kind: 'Practical demonstration', title: 'Practical Exercise', en: 'Test x1=1, w1=0.8, bias=-0.3.', te: 'గణన చేయండి.', required: true, url: '', duration: 0, files: [], approval: false, minMarks: 0, aiGenerated: false },
    { id: secIds.quiz, kind: 'Quiz', title: 'Lesson Quiz', en: 'Pass the quiz.', te: 'క్విజ్ పూర్తి చేయండి.', required: true, url: '', duration: 0, files: [], approval: false, minMarks: 0, aiGenerated: false },
    { id: secIds.assignment, kind: 'Assignment', title: 'Lab Assignment', en: 'Submit for faculty grading.', te: 'అసైన్‌మెంట్ సమర్పించండి.', required: true, url: '', duration: 0, files: [], approval: true, minMarks: 70, aiGenerated: false },
  ];

  const editor1 = (await req('/studio/lessons/' + day1.id + '/editor', 200, { token: facultyToken })).data;
  const savedDraft = (await req('/studio/lessons/' + day1.id + '/draft', 200, { method: 'PUT', token: facultyToken, data: { sections: day1Sections, revision: editor1.revision } })).data;
  assert.equal(savedDraft.state, 'DRAFT');

  // Cannot publish directly from DRAFT
  await req('/studio/publication', 409, { method: 'POST', token: adminToken, data: { lessonIds: [day1.id], action: 'PUBLISHED' } });
  // Faculty submits for review -> Faculty/Admin approves -> Admin publishes (faculty blocked from PUBLISHED)
  await req('/studio/publication', 204, { method: 'POST', token: facultyToken, data: { lessonIds: [day1.id], action: 'REVIEW' } });
  await req('/studio/publication', 204, { method: 'POST', token: facultyToken, data: { lessonIds: [day1.id], action: 'APPROVED', notes: 'Verified AI draft' } });
  await req('/studio/publication', 403, { method: 'POST', token: facultyToken, data: { lessonIds: [day1.id], action: 'PUBLISHED' } });
  await req('/studio/publication', 204, { method: 'POST', token: adminToken, data: { lessonIds: [day1.id], action: 'PUBLISHED' } });

  // Draft course still hidden from enrolled student until admin publishes the course itself
  assert.equal((await req('/learning/courses', 200, { token: studentAToken })).data.some((c: { id: string }) => c.id === course.id), false);
  await req('/learning/lessons/' + day1.id, 404, { token: studentAToken });

  // Publish course now that validated published lesson exists -> appears in public catalog, available courses & student enrollment
  const pubRes = (await req('/staff/courses/' + course.id, 200, { method: 'PATCH', token: adminToken, data: { published: true } })).data;
  assert.equal(pubRes.status, 'PUBLISHED');
  const publicCatalog = (await req('/courses', 200)).data as { id: string; thumbnail: string; status: string }[];
  const catalogEntry = publicCatalog.find(c => c.id === course.id);
  assert.ok(catalogEntry);
  assert.match(catalogEntry.thumbnail, new RegExp('^/api/studio/courses/' + course.id + '/thumbnail'));
  const publicThumbImg = await req(catalogEntry.thumbnail.replace(/^\/api/, ''), 200);
  assert.equal(publicThumbImg.headers.get('content-type'), 'image/png');
  assert.equal((await req('/learning/courses', 200, { token: studentAToken })).data.some((c: { id: string }) => c.id === course.id), true);

  // Unenrolled Student B sees newly published course in /learning/available-courses and cannot access private enrollments
  const availableForB = (await req('/learning/available-courses', 200, { token: studentBToken })).data as { id: string }[];
  assert.equal(availableForB.some(c => c.id === course.id), true);

  // Publish Day 2 as well
  const day2Sec: Section[] = [{ id: '22222222-2222-4222-8222-222222222201', kind: 'Introduction', title: 'Gradient Descent Intro', en: 'Welcome to Day 2.', te: 'రెండవ రోజుకు స్వాగతం.', required: true, url: '', duration: 0, files: [], approval: false, minMarks: 0, aiGenerated: false }];
  await req('/studio/lessons/' + day2.id + '/draft', 200, { method: 'PUT', token: adminToken, data: { sections: day2Sec, revision: null } });
  await req('/studio/publication', 204, { method: 'POST', token: adminToken, data: { lessonIds: [day2.id], action: 'REVIEW' } });
  await req('/studio/publication', 204, { method: 'POST', token: adminToken, data: { lessonIds: [day2.id], action: 'APPROVED' } });
  await req('/studio/publication', 204, { method: 'POST', token: adminToken, data: { lessonIds: [day2.id], action: 'PUBLISHED' } });

  // 5. Sequential locking enforcement (backend API level!)
  await req('/learning/lessons/' + day2.id, 423, { token: studentAToken });
  await req('/studio/lessons/' + day2.id + '/path', 423, { token: studentAToken });
  await req('/tutor/lessons/' + day2.id + '/ask', 423, { method: 'POST', token: studentAToken, data: { question: 'What is Day 2?', language: 'en' } });
  // Student B is NOT enrolled in this course
  await req('/learning/lessons/' + day1.id, 404, { token: studentBToken });
  await req('/studio/files/' + uploadedPdf.id + '/link', 404, { token: studentBToken });

  // Day 1 step 1 (Theory) unlocked, step 3 (PDF) locked -> studentA cannot fetch PDF yet!
  await req('/studio/files/' + uploadedPdf.id + '/link', 403, { token: studentAToken });
  await req('/learning/lessons/' + day1.id + '/progress', 423, { method: 'PUT', token: studentAToken });

  // Complete Theory -> unlocks Video
  await req('/studio/lessons/' + day1.id + '/workspace', 200, { method: 'PUT', token: studentAToken, data: { section: secIds.theory, complete: true } });
  // Watching without confirmed=true does NOT complete Video
  await req('/studio/lessons/' + day1.id + '/videos/' + secIds.video + '/progress', 200, { method: 'PUT', token: studentAToken, data: { watchedSeconds: 45, durationSeconds: 180, maxPositionSeconds: 45, confirmed: false } });
  await req('/studio/files/' + uploadedPdf.id + '/link', 403, { token: studentAToken });
  // Explicit confirmation unlocks PDF
  await req('/studio/lessons/' + day1.id + '/videos/' + secIds.video + '/progress', 200, { method: 'PUT', token: studentAToken, data: { watchedSeconds: 180, durationSeconds: 180, maxPositionSeconds: 180, confirmed: true } });

  const linkRes = (await req('/studio/files/' + uploadedPdf.id + '/link?download=1', 200, { token: studentAToken })).data;
  const viewPath = linkRes.url.replace(/^\/api/, '');
  const pdfDownload = await req(viewPath, 200);
  assert.equal((pdfDownload.data as Buffer).subarray(0, 5).toString(), '%PDF-');

  // Complete PDF & Practice -> unlocks Quiz
  const readingView = '/learning/lessons/' + day1.id + '/reading/view';
  const readingConfirm = '/learning/lessons/' + day1.id + '/reading/confirm';
  const confirmBody = { sectionId: secIds.pdf, confirmed: true };
  await req(readingView, 204, { method: 'PUT', token: studentAToken, data: { fileId: uploadedPdf.id, page: 1, seconds: 12 } });
  assert.equal(await db.lessonProgress.count({ where: { lessonId: day1.id, studentId: studentA.id } }), 0);
  assert.equal(await db.lessonReading.count({ where: { lessonId: day1.id, studentId: studentA.id, confirmedAt: { not: null } } }), 0);
  await req(readingConfirm, 404, { method: 'POST', token: studentBToken, data: confirmBody });
  await req(readingConfirm, 400, { method: 'POST', token: studentAToken, data: { ...confirmBody, confirmed: false } });
  await req('/studio/lessons/' + day1.id + '/workspace', 409, { method: 'PUT', token: studentAToken, data: { section: secIds.pdf, complete: true } });
  const confirmedReading = await req(readingConfirm, 200, { method: 'POST', token: studentAToken, data: confirmBody });
  assert.equal(confirmedReading.data.completedAt, null);
  await req(readingConfirm, 200, { method: 'POST', token: studentAToken, data: confirmBody });
  const readings = await db.lessonReading.findMany({ where: { lessonId: day1.id, studentId: studentA.id } });
  assert.equal(readings.length, 1);
  assert.equal(readings[0].resourceKey, uploadedPdf.id);
  assert.ok(readings[0].openedAt && readings[0].confirmedAt);
  assert.equal(readings[0].verificationMethod, 'SELF_CONFIRMATION');
  assert.deepEqual(readings[0].pagesViewed, [1]);
  assert.equal(readings[0].viewingSeconds, 12);
  await req('/learning/lessons/' + day2.id, 423, { token: studentAToken });
  await req('/studio/lessons/' + day1.id + '/workspace', 200, { method: 'PUT', token: studentAToken, data: { section: secIds.practice, complete: true } });

  // Pass Quiz -> unlocks Assignment
  const started = (await req('/learning/quizzes/' + quiz.id + '/start', 200, { method: 'POST', token: studentAToken })).data;
  const qRows = await db.question.findMany({ where: { quizId: quiz.id }, include: { options: true } });
  const answers = Object.fromEntries(qRows.map(q => [q.id, q.options.find(o => o.correct)!.id]));
  const gradedQuiz = (await req('/learning/quiz-attempts/' + started.attempt.id + '/submit', 200, { method: 'POST', token: studentAToken, data: { answers } })).data;
  assert.equal(gradedQuiz.passed, true);

  // Submit Assignment -> since approval=true, Day 2 stays LOCKED until faculty grades >= 70
  const subForm = new FormData();
  subForm.set('answer', 'Output is 1 because 0.8 - 0.3 = 0.5 > 0.');
  const sub = (await req('/learning/assignments/' + assignment.id + '/submissions', 201, { method: 'POST', token: studentAToken, data: subForm })).data;
  await req('/learning/lessons/' + day2.id, 423, { token: studentAToken });

  // Faculty grades with 85 -> Day 1 completes & Day 2 unlocks!
  await req('/staff/submissions/' + sub.id, 200, { method: 'PATCH', token: facultyToken, data: { marks: 85, feedback: 'Great calculation!' } });
  await req('/learning/lessons/' + day2.id, 200, { token: studentAToken });
  const reports = (await req('/staff/students', 200, { token: facultyToken })).data;
  const readingReport = reports.find((item: { courseId: string; studentId: string }) => item.courseId === course.id && item.studentId === studentA.id);
  assert.ok(readingReport.progressPercent > 0);
  assert.ok(readingReport.weekProgress[0].lessons[0].completedAt);
  assert.equal(readingReport.weekProgress[0].lessons[0].readings[0].resourceKey, uploadedPdf.id);

  // 6. Course-level resource management (PDF upload, YouTube link, authorized link, replace, delete)
  const courseResList = (await req('/studio/courses/' + course.id + '/resources', 200, { token: adminToken })).data;
  assert.equal(courseResList.length, 0);
  const coursePdfForm = new FormData();
  coursePdfForm.set('file', new Blob([Uint8Array.from(pdfBytes)], { type: 'application/pdf' }), 'syllabus-overview.pdf');
  coursePdfForm.set('title', 'Course Syllabus PDF');
  coursePdfForm.set('language', 'Both');
  const uploadedCourseRes = (await req('/studio/courses/' + course.id + '/resources/upload', 201, { method: 'POST', token: adminToken, data: coursePdfForm })).data;
  const courseResLink = (await req('/studio/resources/' + uploadedCourseRes.id + '/link?download=1', 200, { token: studentAToken })).data;
  const courseResDl = await req(courseResLink.url.replace(/^\/api/, ''), 200);
  assert.equal((courseResDl.data as Buffer).subarray(0, 5).toString(), '%PDF-');
  const ytCourseRes = (await req('/studio/courses/' + course.id + '/resources', 201, {
    method: 'POST',
    token: adminToken,
    data: { title: 'Course Intro Video', kind: 'VIDEO', url: 'https://www.youtube.com/watch?v=dQw4w9WgXcQ', language: 'English', published: true },
  })).data;
  const courseReplaceForm = new FormData();
  const syllabusText = 'Spectral calibration uses a reference signal to correct sensor drift.';
  const syllabusPdf = await makeValidPdfBuffer(syllabusText);
  courseReplaceForm.set('file', new Blob([Uint8Array.from(syllabusPdf)], { type: 'application/pdf' }), 'syllabus-v2.pdf');
  await req('/studio/resources/' + uploadedCourseRes.id + '/replace', 200, { method: 'POST', token: adminToken, data: courseReplaceForm });
  await req('/studio/resources/' + ytCourseRes.id, 204, { method: 'DELETE', token: adminToken });

  const nextCourse = (await req('/staff/courses', 201, {
    method: 'POST', token: adminToken,
    data: { title: 'Advanced Studio Course', slug: prefix + '-next', description: 'Advanced AI study', duration: 7, prerequisiteCourseId: course.id },
  })).data;
  nextCourseId = nextCourse.id;
  await req('/studio/courses/' + nextCourseId + '/resources', 201, {
    method: 'POST', token: adminToken,
    data: { title: 'Advanced reading', kind: 'LINK', url: 'https://example.com/reading', language: 'English', published: true },
  });
  await req('/staff/courses/' + nextCourseId, 200, { method: 'PATCH', token: adminToken, data: { published: true } });
  await req('/staff/enrollments', 200, { method: 'POST', token: adminToken, data: { courseId: nextCourseId, studentId: studentA.id, facultyId: facultyUser.id } });
  const enrolled = async () => (await req('/learning/courses', 200, { token: studentAToken })).data as { id: string }[];
  assert.equal((await enrolled()).some(item => item.id === nextCourseId), false);
  await req('/learning/quizzes/' + quiz.id + '/start', 423, { method: 'POST', token: studentAToken });
  const finishUrl = '/learning/courses/' + course.id + '/pdfs/' + uploadedCourseRes.id + '/finish';
  await req(finishUrl, 404, { method: 'POST', token: studentBToken });
  const finished = (await req(finishUrl, 200, { method: 'POST', token: studentAToken })).data;
  assert.equal(finished.remaining, 0);
  assert.equal(finished.nextCourseId, nextCourseId);
  assert.deepEqual((await req(finishUrl, 200, { method: 'POST', token: studentAToken })).data, finished);
  assert.equal((await enrolled()).some(item => item.id === nextCourseId), true);
  await req('/learning/quizzes/' + quiz.id + '/start', 200, { method: 'POST', token: studentAToken });

  // 7. AI Tutor RAG: honest unconfigured state + configured provider verification
  const statusUnconf = (await req('/tutor/status', 200, { token: studentAToken })).data;
  assert.equal(statusUnconf.configured, false);

  const dashTutor = (await req('/tutor/ask', 200, { method: 'POST', token: studentAToken, data: { question: 'What is perceptron?', language: 'en' } })).data;
  assert.equal(dashTutor.needsContext, false);
  assert.equal(dashTutor.configured, false);
  assert.equal(dashTutor.threadId, null);

  const unconfiguredAsk = (await req('/tutor/lessons/' + day1.id + '/ask', 200, { method: 'POST', token: studentAToken, data: { question: 'What does perceptron do with weights and activation threshold?', language: 'en', section: secIds.theory } })).data;
  assert.equal(unconfiguredAsk.needsContext, false);
  assert.equal(unconfiguredAsk.configured, false);
  assert.match(unconfiguredAsk.answer, /not configured/i);
  assert.ok(unconfiguredAsk.citations.length > 0);

  // Spin up local mock OpenAI-compatible provider to verify grounded EN & TE delivery without leaking faculty notes
  await db.lesson.update({ where: { id: day1.id }, data: { content: { facultyNotes: 'STAFF_ONLY_SENTINEL', check: { answer: 'QUIZ_KEY_SENTINEL' } } } });
  let seenBodies: string[] = [];
  const mockAi = createServer((reqHttp, resHttp) => {
    const chunks: Buffer[] = [];
    reqHttp.on('data', c => chunks.push(c));
    reqHttp.on('end', () => {
      const raw = Buffer.concat(chunks).toString('utf8');
      seenBodies.push(raw);
      const parsed = JSON.parse(raw) as { stream: boolean; messages: { content: string }[] };
      const question = parsed.messages.at(-1)!.content;
      const evidence = question.startsWith('{') ? (JSON.parse(question).officialExcerpts ?? []) as { source: string; reference: number }[] : [];
      const pdf = evidence.find(item => item.source.includes('Course Syllabus PDF'));
      const sys = parsed.messages[0]?.content ?? '';
      const reply = sys.includes('Telugu')
        ? 'పెర్సెప్ట్రాన్ ఇన్‌పుట్‌లను బరువులతో గుణించి బయాస్ కలుపుతుంది (Perceptron Theory).'
        : 'From Perceptron Theory and Day 1 Perceptron Study Guide: it combines weighted inputs and bias.';
      const output = reply + (pdf ? ' [' + pdf.reference + ']' : '');
      if (parsed.stream) {
        resHttp.writeHead(200, { 'Content-Type': 'text/event-stream' });
        resHttp.write('data: ' + JSON.stringify({ choices: [{ delta: { content: output.slice(0, 24) } }] }) + '\n\n');
        resHttp.end('data: ' + JSON.stringify({ choices: [{ delta: { content: output.slice(24) } }] }) + '\n\ndata: [DONE]\n\n');
      } else {
        resHttp.writeHead(200, { 'Content-Type': 'application/json' });
        resHttp.end(JSON.stringify({ choices: [{ message: { content: output } }] }));
      }
    });
  });
  await new Promise<void>(resolve => mockAi.listen(0, '127.0.0.1', () => resolve()));
  const aiAddr = mockAi.address();
  assert.ok(aiAddr && typeof aiAddr !== 'string');
  process.env.TUTOR_API_KEY = 'test-local-mock-key';
  process.env.TUTOR_BASE_URL = 'http://127.0.0.1:' + aiAddr.port;
  try {
    const statusConf = (await req('/tutor/status', 200, { token: studentAToken })).data;
    assert.equal(statusConf.configured, true);

    const general = (await req('/tutor/ask', 200, { method: 'POST', token: studentAToken, data: {
      question: 'How do I build a React component?', grounding: 'auto',
    } })).data;
    assert.ok(general.threadId);
    assert.equal(general.intent, 'general');
    assert.deepEqual(general.citations, []);
    assert.equal(JSON.parse(seenBodies.at(-1)!).messages.at(-1).content, 'How do I build a React component?');
    const followup = { question: 'Explain that in Telugu', threadId: general.threadId, language: 'te', grounding: 'auto' };
    await req('/tutor/ask', 404, { method: 'POST', token: studentBToken, data: followup });
    const resumed = (await req('/tutor/ask', 200, { method: 'POST', token: studentAToken, data: followup })).data;
    assert.equal(resumed.threadId, general.threadId);
    assert.equal(resumed.intent, 'follow-up');
    assert.equal(JSON.parse(seenBodies.at(-1)!).messages[1].content, 'How do I build a React component?');
    const getChat = async () => (await req('/tutor/threads', 200, { token: studentAToken })).data.find((item: { id: string }) => item.id === general.threadId);
    assert.equal((await getChat()).messages.length, 4);
    const regenerated = (await req('/tutor/ask', 200, { method: 'POST', token: studentAToken, data: {
      threadId: general.threadId, regenerate: true, language: 'te',
    } })).data;
    assert.equal(regenerated.replacedMessageId, (await getChat()).messages.at(-1).id);
    assert.equal((await getChat()).messages.length, 4);
    assert.deepEqual((await req('/tutor/threads', 200, { token: studentBToken })).data, []);
    const unrelated = (await req('/tutor/ask', 200, { method: 'POST', token: studentAToken, data: {
      courseId: course.id, question: 'How large is the Moon?', grounding: 'auto',
    } })).data;
    assert.equal(unrelated.intent, 'general');
    assert.equal(JSON.parse(seenBodies.at(-1)!).messages.at(-1).content, 'How large is the Moon?');

    const syllabusQuestion = { courseId: course.id, question: 'How does spectral calibration correct sensor drift?', language: 'en' };
    const courseTutor = (await req('/tutor/ask', 200, { method: 'POST', token: studentAToken, data: syllabusQuestion })).data;
    assert.equal(courseTutor.configured, true);
    assert.ok(courseTutor.citations.some((item: { source: string }) => item.source.includes('Course Syllabus PDF')));
    assert.ok(seenBodies.at(-1)?.includes(syllabusText));
    const threadPath = '/tutor/threads?courseId=' + course.id;
    assert.ok((await req(threadPath, 200, { token: studentAToken })).data.some((item: { id: string }) => item.id === courseTutor.threadId));
    await req('/tutor/ask', 404, { method: 'POST', token: studentBToken, data: syllabusQuestion });
    const weekTutor = (await req('/tutor/ask', 200, { method: 'POST', token: studentAToken, data: { ...syllabusQuestion, weekId: mod1.id } })).data;
    assert.equal(weekTutor.context.weekId, mod1.id);
    assert.equal(weekTutor.context.lessonId, undefined);
    assert.ok((await req(threadPath + '&weekId=' + mod1.id, 200, { token: studentAToken })).data.some((item: { id: string }) => item.id === weekTutor.threadId));
    await req('/tutor/ask', 404, { method: 'POST', token: studentAToken, data: { ...syllabusQuestion, courseId: nextCourseId, weekId: mod1.id } });
    await req('/tutor/ask', 404, { method: 'POST', token: studentAToken, data: { ...syllabusQuestion, courseId: nextCourseId, threadId: courseTutor.threadId } });
    await req('/tutor/ask', 404, { method: 'POST', token: studentAToken, data: { ...syllabusQuestion, weekId: mod2.id, lessonId: day1.id } });

    const contextIds = { courseId: course.id, weekId: mod1.id, lessonId: day1.id };
    const enTutor = (await req('/tutor/ask', 200, { method: 'POST', token: studentAToken, data: { ...contextIds, question: 'What does perceptron do with weights and activation threshold?', language: 'en', section: secIds.theory } })).data;
    assert.equal(enTutor.configured, true);
    assert.equal(enTutor.context.courseId, course.id);
    assert.equal(enTutor.context.weekId, mod1.id);
    assert.equal(enTutor.context.lessonId, day1.id);
    assert.match(enTutor.answer, /Perceptron Theory/i);

    const teTutor = (await req('/tutor/ask', 200, { method: 'POST', token: studentAToken, data: { ...contextIds, question: 'పెర్సెప్ట్రాన్ అంటే ఏమిటి?', language: 'te', threadId: enTutor.threadId } })).data;
    assert.match(teTutor.answer, /పెర్సెప్ట్రాన్/);
    assert.equal(seenBodies.some(b => b.includes('facultyNotes')), false);
    assert.equal(seenBodies.some(b => b.includes('STAFF_ONLY_SENTINEL') || b.includes('QUIZ_KEY_SENTINEL')), false);
    assert.equal(seenBodies.some(b => b.includes(studentA.email) || b.includes(studentB.email)), false);
  } finally {
    delete process.env.TUTOR_API_KEY;
    delete process.env.TUTOR_BASE_URL;
    mockAi.close();
  }

  const legacyWeek = await db.courseModule.create({ data: { courseId: nextCourseId, title: 'Reading and assessment', position: 1 } });
  const legacyLesson = await db.lesson.create({ data: { moduleId: legacyWeek.id, title: 'Legacy reading lesson', day: 1, visible: true, content: {} } });
  const legacyPdfForm = new FormData();
  legacyPdfForm.set('file', new Blob([Uint8Array.from(pdfBytes)], { type: 'application/pdf' }), 'legacy-reading.pdf');
  await req('/studio/lessons/' + legacyLesson.id + '/files', 201, { method: 'POST', token: adminToken, data: legacyPdfForm });
  const legacyQuiz = (await req('/staff/lessons/' + legacyLesson.id + '/quizzes', 201, {
    method: 'POST', token: adminToken, data: {
      title: 'Required reading quiz', durationSeconds: 300, passPercent: 70, maxAttempts: 2, required: true,
      questions: [
        { text: 'What combines inputs?', explanation: 'The model combines inputs.', difficulty: 'FOUNDATION', options: ['Model', 'Database'], correct: 0 },
        { text: 'What weights the inputs?', explanation: 'Model weights.', difficulty: 'FOUNDATION', options: ['Model weights', 'A timer'], correct: 0 },
      ],
    },
  })).data;
  const legacyProgress = { lessonId: legacyLesson.id, studentId: studentA.id };
  await req('/learning/lessons/' + legacyLesson.id + '/progress', 423, { method: 'PUT', token: studentAToken });
  const legacyConfirmation = (await req('/learning/lessons/' + legacyLesson.id + '/reading/confirm', 200, { method: 'POST', token: studentAToken, data: { confirmed: true } })).data;
  assert.equal(legacyConfirmation.remaining, 'the required quiz');
  assert.equal(legacyConfirmation.completedAt, null);
  const legacyAttempt = (await req('/learning/quizzes/' + legacyQuiz.id + '/start', 200, { method: 'POST', token: studentAToken })).data;
  const legacyQuestions = await db.question.findMany({ where: { quizId: legacyQuiz.id }, include: { options: true } });
  const legacyAnswers = Object.fromEntries(legacyQuestions.map(question => [question.id, question.options.find(option => option.correct)!.id]));
  await req('/learning/quiz-attempts/' + legacyAttempt.attempt.id + '/submit', 200, { method: 'POST', token: studentAToken, data: { answers: legacyAnswers } });
  assert.ok(await db.lessonProgress.findUnique({ where: { studentId_lessonId: legacyProgress } }));

  // 8. Faculty Doubts & Replies
  const doubt = (await req('/tutor/lessons/' + day1.id + '/doubts', 201, { method: 'POST', token: studentAToken, data: { title: 'Bias question', question: 'Why do we add a bias term?' } })).data;
  const filtered = (await req('/tutor/doubts?courseId=' + course.id + '&day=1&status=OPEN', 200, { token: facultyToken })).data;
  assert.equal(filtered.length, 1);
  await req('/tutor/doubts/' + doubt.id + '/replies', 201, { method: 'POST', token: facultyToken, data: { body: 'Bias shifts the decision boundary away from the origin.', status: 'RESOLVED' } });

  // 9. Admin Studio summary
  const summary = (await req('/studio/summary', 200, { token: adminToken })).data;
  assert.ok(summary.uploadedPdfs >= 1);
  assert.ok(summary.pdfResources >= 2);
  assert.ok(summary.totalResources >= 2);
  assert.ok(summary.videoLectures >= 1);

  // 10. Public visibility, private thumbnail protection, thumbnail replace/remove & Archiving
  await req('/staff/courses/' + course.id, 200, { method: 'PATCH', token: adminToken, data: { publicVisible: false } });
  assert.equal((await req('/courses', 200)).data.some((c: { id: string }) => c.id === course.id), false);
  assert.equal((await req('/learning/courses', 200, { token: studentAToken })).data.some((c: { id: string }) => c.id === course.id), true);
  assert.equal((await req('/learning/available-courses', 200, { token: studentBToken })).data.some((c: { id: string }) => c.id === course.id), false);
  // Enrolled student A can still view private course thumbnail; unenrolled student B is rejected
  await req('/studio/courses/' + course.id + '/thumbnail/preview', 200, { token: studentAToken });
  await req('/studio/courses/' + course.id + '/thumbnail/preview', 404, { token: studentBToken });

  // Student B self-enrolls when course is public & open (and duplicate enroll is prevented)
  await req('/staff/courses/' + course.id, 200, { method: 'PATCH', token: adminToken, data: { publicVisible: true } });
  const enroll1 = (await req('/learning/courses/' + course.id + '/enroll', 200, { method: 'POST', token: studentBToken })).data;
  const enroll2 = (await req('/learning/courses/' + course.id + '/enroll', 200, { method: 'POST', token: studentBToken })).data;
  assert.equal(enroll1.id, enroll2.id);
  assert.equal(await db.enrollment.count({ where: { courseId: course.id, studentId: studentB.id } }), 1);

  // Replace thumbnail -> new versioned URL; delete thumbnail -> cleared
  const replaceThumbForm = new FormData();
  replaceThumbForm.set('file', new Blob([pngBytes], { type: 'image/png' }), 'cover-v2.png');
  const replacedThumb = (await req('/studio/courses/' + course.id + '/thumbnail', 200, { method: 'POST', token: adminToken, data: replaceThumbForm })).data as { thumbnail: string };
  assert.notEqual(replacedThumb.thumbnail, thumbUploaded.thumbnail);
  await req('/studio/courses/' + course.id + '/thumbnail', 204, { method: 'DELETE', token: adminToken });
  const clearedCourse = (await req('/courses', 200)).data.find((c: { id: string }) => c.id === course.id);
  assert.equal(clearedCourse.thumbnail, '');

  await req('/staff/courses/' + course.id, 200, { method: 'PATCH', token: adminToken, data: { archived: true } });
  assert.equal((await req('/courses', 200)).data.some((c: { id: string }) => c.id === course.id), false);
  assert.equal((await req('/learning/courses', 200, { token: studentAToken })).data.some((c: { id: string }) => c.id === course.id), false);
  await req('/learning/lessons/' + day1.id, 404, { token: studentAToken });

  // 11. API 404 is never rewritten to HTML even for HTML Accept header
  const missingApi = await fetch(base + '/not-a-real-endpoint-xyz', { headers: { Accept: 'text/html' } });
  assert.equal(missingApi.status, 404);
  const missingBody = (await missingApi.json()) as { error: string };
  assert.equal(missingBody.error, 'Endpoint unavailable');

  // 12. CORS preflight & error responses preserve Access-Control-Allow-Origin headers
  const { config: appConfig } = await import('../server/core.js');
  const testOrigin = appConfig.WEB_ORIGIN;
  const preflight = await fetch(base + '/studio/courses/' + course.id + '/resources/upload', {
    method: 'OPTIONS',
    headers: {
      Origin: testOrigin,
      'Access-Control-Request-Method': 'POST',
      'Access-Control-Request-Headers': 'Authorization',
    },
  });
  assert.equal(preflight.status, 204);
  assert.equal(preflight.headers.get('access-control-allow-origin'), testOrigin);
  assert.equal(preflight.headers.get('access-control-allow-credentials'), 'true');

  const unauthUpload = await fetch(base + '/studio/courses/' + course.id + '/resources/upload', {
    method: 'POST',
    headers: { Origin: testOrigin },
    body: coursePdfForm,
  });
  assert.equal(unauthUpload.status, 401);
  assert.equal(unauthUpload.headers.get('access-control-allow-origin'), testOrigin);
  assert.equal(unauthUpload.headers.get('access-control-allow-credentials'), 'true');
});
