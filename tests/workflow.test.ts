import assert from 'node:assert/strict';
import { createHash, randomBytes } from 'node:crypto';
import jwt from 'jsonwebtoken';
import { readFile } from 'node:fs/promises';
import { once } from 'node:events';
import test from 'node:test';
import bcrypt from 'bcryptjs';
import 'dotenv/config';
import { curriculum } from '../prisma/lessons/index.js';

test('PostgreSQL API workflow covers admin-only courses, three roles, uploads, quizzes, and certificates', { skip: !process.env.TEST_DATABASE_URL }, async t => {
  process.env.NODE_ENV = 'test';
  process.env.DATABASE_URL = process.env.TEST_DATABASE_URL;
  process.env.JWT_SECRET = randomBytes(48).toString('hex');
  const { app } = await import('../server/index.js');
  const { db } = await import('../server/core.js');
  const { assignCourse } = await import('../server/enrollment.js');
  const { removeFile } = await import('../server/teaching-storage.js');
  const server = app.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const address = server.address();
  assert.ok(address && typeof address !== 'string');
  const base = 'http://127.0.0.1:' + address.port + '/api';
  const prefix = 'test-' + randomBytes(6).toString('hex');
  const password = randomBytes(18).toString('hex');
  let createdCourseId = '';
  let revisionQuizId: string | undefined;

  t.after(async () => {
    server.close();
    const users = await db.user.findMany({ where: { email: { startsWith: prefix } }, select: { id: true } });
    await db.$transaction([
      db.auditLog.deleteMany({ where: { actorId: { in: users.map(user => user.id) } } }),
      db.user.deleteMany({ where: { email: { startsWith: prefix } } }),
    ]);
    if (revisionQuizId) await db.quiz.deleteMany({ where: { id: revisionQuizId } });
    if (createdCourseId) {
      const course = await db.course.findUnique({ where: { id: createdCourseId }, select: { thumbnailFileKey: true } });
      if (course?.thumbnailFileKey) await removeFile(course.thumbnailFileKey).catch(() => {});
      await db.course.deleteMany({ where: { id: createdCourseId } });
    }
    await db.$disconnect();
  });

  async function request(path: string, expected: number, options: { method?: string; data?: unknown; token?: string; cookie?: string } = {}) {
    const headers = new Headers();
    if (options.token) headers.set('Authorization', 'Bearer ' + options.token);
    if (options.cookie) headers.set('Cookie', options.cookie);
    if (options.data && !(options.data instanceof FormData)) headers.set('Content-Type', 'application/json');
    const response = await fetch(base + path, {
      method: options.method ?? 'GET',
      headers,
      body: options.data instanceof FormData ? options.data : options.data ? JSON.stringify(options.data) : undefined,
    });
    const content = response.headers.get('Content-Type') ?? '';
    const data = content.includes('application/json') ? await response.json() : Buffer.from(await response.arrayBuffer());
    assert.equal(response.status, expected, path + ' ' + JSON.stringify(content.includes('application/json') ? data : content));
    return { data, cookie: response.headers.get('Set-Cookie')?.split(';')[0] ?? '' };
  }

  await request('/health', 200);
  await request('/auth/refresh?restore=1', 204, { method: 'POST' });
  await request('/auth/register', 400, { method: 'POST', data: { email: 'invalid', password: 'weak' } });

  // Public catalog must never return system-seeded courses
  const { data: initialCatalog } = await request('/courses', 200);
  assert.equal((initialCatalog as { slug: string }[]).some(c => c.slug === 'complete-ai-training'), false);
  await request('/learning/courses', 401);

  // Registration creates an un-enrolled student without any automatic demo course
  const student = await request('/auth/register', 201, { method: 'POST', data: { name: 'తెలుగు Learner', email: prefix + '-student@example.invalid', password: 'abcdefgh' } });
  for (const invalid of ['abcdefg', 'abcdefghi']) {
    await request('/auth/register', 400, { method: 'POST', data: { name: 'Length check', email: prefix + '-length@example.invalid', password: invalid } });
  }
  await request('/auth/login', 200, { method: 'POST', data: { email: prefix + '-student@example.invalid', password: 'abcdefgh', role: 'STUDENT' } });
  const second = await request('/auth/register', 201, { method: 'POST', data: { name: 'Second Learner', email: prefix + '-second@example.invalid', password: '12345678' } });
  const refreshHash = (cookie: string) => createHash('sha256').update(cookie.split('=')[1]).digest('hex');
  const originalSession = await db.refreshSession.findUniqueOrThrow({ where: { tokenHash: refreshHash(student.cookie) } });
  const remainingDays = (originalSession.expiresAt.getTime() - Date.now()) / 86_400_000;
  assert.ok(remainingDays > 29 && remainingDays <= 30);
  const updated = await request('/auth/refresh', 200, { method: 'POST', cookie: student.cookie });
  const rotatedSession = await db.refreshSession.findUniqueOrThrow({ where: { tokenHash: refreshHash(updated.cookie) } });
  assert.equal(rotatedSession.expiresAt.getTime(), originalSession.expiresAt.getTime());
  await request('/auth/refresh', 401, { method: 'POST', cookie: student.cookie });
  await request('/auth/refresh?restore=1', 204, { method: 'POST', cookie: student.cookie });
  await request('/auth/login', 401, { method: 'POST', data: { email: prefix + '-student@example.invalid', password, role: 'ADMIN' } });
  const token = updated.data.accessToken;
  const studentId = student.data.user.id;
  const expiredAccess = jwt.sign({ sub: studentId }, process.env.JWT_SECRET!, {
    issuer: 'one-ai', audience: 'one-ai-web', expiresIn: -1,
  });
  await request('/auth/me', 401, { token: expiredAccess });
  const expiringSession = await request('/auth/login', 200, { method: 'POST', data: { email: prefix + '-student@example.invalid', password: 'abcdefgh', role: 'STUDENT' } });
  const expiredHash = refreshHash(expiringSession.cookie);
  await db.refreshSession.update({ where: { tokenHash: expiredHash }, data: { expiresAt: new Date(0) } });
  await request('/auth/refresh', 401, { method: 'POST', cookie: expiringSession.cookie });
  assert.deepEqual((await request('/learning/courses', 200, { token })).data, []);

  await request('/staff/overview', 403, { token });
  await request('/staff/curriculum-quality', 403, { token });
  await request('/staff/admins', 403, { method: 'POST', token, data: { name: 'New Admin', email: prefix + '-new-admin@example.invalid', password } });

  const adminEmail = prefix + '-admin@example.invalid';
  await db.user.create({ data: { name: 'Test Admin', email: adminEmail, roleName: 'ADMIN', passwordHash: await bcrypt.hash(password, 12) } });
  const admin = await request('/auth/login', 200, { method: 'POST', data: { email: adminEmail, password, role: 'ADMIN' } });
  const adminToken = admin.data.accessToken;

  // Admin creates a real course -> starts as DRAFT
  const createdCourse = (await request('/staff/courses', 201, {
    method: 'POST',
    token: adminToken,
    data: {
      title: 'Admin Workflow Course',
      slug: prefix + '-course',
      description: 'End-to-end admin authored course',
      duration: 14,
      strictDays: false,
      releaseMode: 'OPEN',
    },
  })).data;
  createdCourseId = createdCourse.id;
  assert.equal(createdCourse.published, false);
  assert.equal(createdCourse.createdById, admin.data.user.id);

  // Uploaded covers are persisted in private object storage and previewable on drafts.
  const image = await readFile('public/one-ai-logo.webp');
  const imageForm = new FormData();
  imageForm.set('file', new Blob([new Uint8Array(image)], { type: 'image/webp' }), 'course-cover.webp');
  const imageUpload = await request('/studio/courses/' + createdCourse.id + '/thumbnail', 200, { method: 'POST', token: adminToken, data: imageForm });
  assert.match(imageUpload.data.thumbnail, /\/api\/studio\/courses\/.*\/thumbnail\?v=/);
  await request('/studio/courses/' + createdCourse.id + '/thumbnail', 404);
  const adminPreview = await request('/studio/courses/' + createdCourse.id + '/thumbnail/preview', 200, { token: adminToken });
  assert.equal(adminPreview.data.toString('ascii', 0, 4), 'RIFF');
  await request('/studio/courses/' + createdCourse.id + '/thumbnail/preview', 404, { token });
  assert.equal((await request('/learning/available-courses', 200, { token: second.data.accessToken })).data.some((c: { id: string }) => c.id === createdCourse.id), false);

  // Add 2 weekly modules and bilingual lessons + assignments + quizzes
  const week1 = (await request('/staff/courses/' + createdCourse.id + '/modules', 201, { method: 'POST', token: adminToken, data: { title: 'Module 1', position: 1 } })).data;
  const week2 = (await request('/staff/courses/' + createdCourse.id + '/modules', 201, { method: 'POST', token: adminToken, data: { title: 'Module 2', position: 2 } })).data;
  const day1Entry = curriculum[0];
  const day2Entry = curriculum[7];
  const day1 = (await request('/staff/modules/' + week1.id + '/lessons', 201, { method: 'POST', token: adminToken, data: { title: day1Entry.title, day: 1, content: day1Entry.content } })).data;
  const day2 = (await request('/staff/modules/' + week2.id + '/lessons', 201, { method: 'POST', token: adminToken, data: { title: day2Entry.title, day: 2, content: day2Entry.content } })).data;
  const assignment1 = (await request('/staff/lessons/' + day1.id + '/assignments', 201, {
    method: 'POST',
    token: adminToken,
    data: { title: 'Day 1 · ' + day1Entry.title, instructions: day1Entry.content.assignment, instructionsTe: day1Entry.content.assignmentTe, maxMarks: 100, dueAt: null },
  })).data;
  await request('/staff/lessons/' + day2.id + '/assignments', 201, {
    method: 'POST',
    token: adminToken,
    data: { title: 'Day 2 · ' + day2Entry.title, instructions: day2Entry.content.assignment, instructionsTe: day2Entry.content.assignmentTe, maxMarks: 100, dueAt: null },
  });
  await request('/staff/lessons/' + day1.id + '/quizzes', 201, {
    method: 'POST',
    token: adminToken,
    data: {
      title: 'Week 1 assessment',
      durationSeconds: 900,
      passPercent: 70,
      maxAttempts: 3,
      required: true,
      questions: day1Entry.quiz.map(q => ({ text: q.text, explanation: q.explanation, difficulty: q.difficulty, options: q.options, correct: q.correct })),
    },
  });
  await request('/staff/lessons/' + day2.id + '/quizzes', 201, {
    method: 'POST',
    token: adminToken,
    data: {
      title: 'Week 2 assessment',
      durationSeconds: 900,
      passPercent: 70,
      maxAttempts: 3,
      required: true,
      questions: day2Entry.quiz.map(q => ({ text: q.text, explanation: q.explanation, difficulty: q.difficulty, options: q.options, correct: q.correct })),
    },
  });

  // Draft course is still invisible publicly and inaccessible to students
  assert.equal((await request('/courses', 200)).data.some((c: { id: string }) => c.id === createdCourse.id), false);
  const assignment = await request('/staff/enrollments', 200, {
    method: 'POST', token: adminToken, data: { courseId: createdCourse.id, studentId },
  });
  assert.equal(assignment.data.studentId, studentId);
  assert.ok(assignment.data.createdAt);
  assert.deepEqual((await request('/learning/enrollment-status', 200, { token })).data, { pending: 1, locked: 0 });
  assert.deepEqual((await request('/learning/enrollment-status', 200, { token: second.data.accessToken })).data, { pending: 0, locked: 0 });
  assert.deepEqual((await request('/learning/courses', 200, { token })).data, []);
  await request('/learning/lessons/' + day1.id, 404, { token });

  // This test exercises historical lessons. The studio workflow test covers
  // draft review and publication of newly managed sections through the APIs.
  await db.lesson.updateMany({ where: { id: { in: [day1.id, day2.id] } }, data: { visible: true } });

  // Admin publishes course -> visible on public catalog
  await request('/staff/courses/' + createdCourse.id, 200, { method: 'PATCH', token: adminToken, data: { published: true } });
  const catalogAfterPublish = (await request('/courses', 200)).data as { id: string }[];
  assert.equal(catalogAfterPublish.some(c => c.id === createdCourse.id), true);
  const enrolled = (await request('/learning/courses', 200, { token })).data.find((c: { id: string }) => c.id === createdCourse.id);
  assert.equal(enrolled?.enrollment.id, assignment.data.id);
  assert.equal(enrolled?.enrollment.status, 'ACTIVE');
  assert.deepEqual((await request('/learning/enrollment-status', 200, { token })).data, { pending: 0, locked: 0 });
  await request('/learning/lessons/' + day1.id, 200, { token });
  await request('/learning/lessons/' + day1.id, 404, { token: second.data.accessToken });
  const publicImage = await request('/studio/courses/' + createdCourse.id + '/thumbnail', 200);
  assert.equal(publicImage.data.toString('ascii', 0, 4), 'RIFF');
  assert.equal((await request('/learning/available-courses', 200, { token: second.data.accessToken })).data.some((c: { id: string; thumbnail: string }) => c.id === createdCourse.id && c.thumbnail === imageUpload.data.thumbnail), true);
  await request('/learning/courses/' + createdCourse.id + '/enroll', 200, { method: 'POST', token: second.data.accessToken });
  await request('/learning/courses/' + createdCourse.id + '/enroll', 200, { method: 'POST', token: second.data.accessToken });
  assert.equal(await db.enrollment.count({ where: { courseId: createdCourse.id, studentId: second.data.user.id } }), 1);
  assert.equal((await request('/learning/courses', 200, { token: second.data.accessToken })).data.some((c: { id: string }) => c.id === createdCourse.id), true);
  const revised = await request('/staff/courses/' + createdCourse.id, 200, { method: 'PATCH', token: adminToken, data: { description: 'Updated existing course description' } });
  assert.equal(revised.data.description, 'Updated existing course description');
  assert.equal((await request('/courses', 200)).data.find((c: { id: string }) => c.id === createdCourse.id)?.description, 'Updated existing course description');

  const newAdminEmail = prefix + '-new-admin@example.invalid';
  await request('/staff/admins', 201, { method: 'POST', token: adminToken, data: { name: 'New Admin', email: newAdminEmail, password } });
  await request('/auth/login', 200, { method: 'POST', data: { email: newAdminEmail, password, role: 'ADMIN' } });
  const facultyEmail = prefix + '-faculty@example.invalid';
  const created = await request('/staff/faculty', 201, { method: 'POST', token: adminToken, data: { name: 'Test Faculty', email: facultyEmail, password } });
  const faculty = await request('/auth/login', 200, { method: 'POST', data: { email: facultyEmail, password, role: 'FACULTY' } });
  const facultyToken = faculty.data.accessToken;
  await request('/staff/users', 403, { token: facultyToken });
  await request('/learning/lessons/' + day1.id, 404, { token: facultyToken });

  // Enroll student & second student
  await request('/staff/enrollments', 200, { method: 'POST', token: adminToken, data: { studentId, facultyId: created.data.id, courseId: createdCourse.id } });
  await request('/learning/certificates/' + createdCourse.id, 409, { method: 'POST', token });

  const lesson = await request('/learning/lessons/' + day1.id, 200, { token });
  assert.match(lesson.data.content.theoryTe[0], /[\u0C00-\u0C7F]/);
  await request('/learning/lessons/' + day1.id + '/bookmark', 200, { method: 'PUT', token, data: { saved: true } });
  await request('/learning/lessons/' + day1.id + '/progress', 200, { method: 'PUT', token });
  const saved = await request('/learning/courses', 200, { token });
  assert.equal(saved.data[0].modules[0].lessons[0].progress.length, 1);

  const coverage = await request('/staff/curriculum-quality', 200, { token: adminToken });
  assert.ok(coverage.data.some((item: { id: string }) => item.id === createdCourse.id));

  await request('/staff/overview', 200, { token: facultyToken });
  const assigned = await request('/staff/students', 200, { token: facultyToken });
  assert.deepEqual(assigned.data.map((entry: { studentId: string }) => entry.studentId), [studentId]);
  await request('/staff/attendance/' + day1.id + '/' + second.data.user.id, 404, { method: 'PUT', token: facultyToken, data: { status: 'PRESENT' } });
  await request('/staff/attendance/' + day1.id + '/' + studentId, 200, { method: 'PUT', token: facultyToken, data: { status: 'PRESENT' } });
  const attendance = await request('/learning/attendance', 200, { token });
  assert.equal(attendance.data[0].status, 'PRESENT');

  // Bulk assignment & release modes
  const extraStudents = [];
  for (const name of ['Bulk One', 'Bulk Two', 'Bulk Three']) {
    extraStudents.push(await db.user.create({ data: { name, email: prefix + '-' + name.replace(' ', '-').toLowerCase() + '@example.invalid', roleName: 'STUDENT', passwordHash: await bcrypt.hash(password, 12), student: { create: {} } } }));
  }
  const bulkInput = { courseId: createdCourse.id, facultyId: created.data.id, startAt: new Date().toISOString(), studentIds: extraStudents.map(item => item.id) };
  const fullAction = { method: 'POST', token: adminToken };
  await request('/staff/enrollments/bulk', 403, { ...fullAction, token: facultyToken, data: bulkInput });
  await request('/staff/enrollments/bulk', 400, { ...fullAction, data: { ...bulkInput, studentIds: [extraStudents[0].id, admin.data.user.id] } });
  await assert.rejects(assignCourse({ ...admin.data.user, id: prefix + '-missing-audit-actor' }, { ...bulkInput, startAt: new Date(bulkInput.startAt) }));
  assert.equal(await db.enrollment.count({ where: { courseId: createdCourse.id, studentId: { in: bulkInput.studentIds } } }), 0);
  const single = await request('/staff/enrollments/bulk', 200, { ...fullAction, data: { ...bulkInput, studentIds: [extraStudents[0].id] } });
  assert.equal(single.data.created, 1);
  const bulk = await request('/staff/enrollments/bulk', 200, { ...fullAction, data: bulkInput });
  assert.equal(bulk.data.created, 2);
  assert.equal(bulk.data.unchanged, 1);

  const release = (mode: string) => request('/staff/courses/' + createdCourse.id, 200, { method: 'PATCH', token: adminToken, data: { releaseMode: mode } });
  await release('SEQUENTIAL');
  const scheduled = await request('/learning/courses', 200, { token });
  assert.deepEqual(scheduled.data[0].modules.map((item: { access: { locked: boolean } }) => item.access.locked), [false, false]); // week 1 is complete so week 2 unlocks

  await release('DATE_BASED');
  const dateInput = { ...bulkInput, studentIds: [studentId] };
  await request('/staff/enrollments/bulk', 200, { ...fullAction, data: { ...dateInput, startAt: new Date(Date.now() + 86400000).toISOString() } });
  await request('/learning/lessons/' + day1.id, 200, { token });
  await request('/learning/lessons/' + day2.id, 423, { token });
  await request('/staff/enrollments/bulk', 200, { ...fullAction, data: { ...dateInput, startAt: new Date(Date.now() - 8 * 86400000).toISOString() } });
  await request('/learning/lessons/' + day2.id, 200, { token });
  await release('OPEN');

  const form = new FormData();
  form.set('answer', 'My practice exercise');
  form.set('attachment', new Blob(['Practice work']), 'notes.txt');
  const submission = await request('/learning/assignments/' + assignment1.id + '/submissions', 201, { method: 'POST', token, data: form });
  await request('/staff/submissions/' + submission.data.id + '/file', 200, { token: facultyToken });
  await request('/staff/submissions/' + submission.data.id, 200, { method: 'PATCH', token: facultyToken, data: { marks: 90, feedback: 'Clear review evidence' } });
  const work = await request('/learning/assignments', 200, { token });
  assert.equal(work.data.find((item: { id: string }) => item.id === assignment1.id).submissions[0].marks, 90);

  // Quiz versioning & full exam completion
  const first = { text: 'Which fixture color is in the original source?', options: ['Blue', 'Red', 'Yellow', 'Green'], correct: 0, explanation: 'The fixture names blue as its source color.', difficulty: 'FOUNDATION' };
  const secondQuestion = { text: 'What source value identifies the fixture?', options: ['A', 'B', 'C', 'D'], correct: 1, explanation: 'The fixture assigns the letter B.', difficulty: 'APPLICATION' };
  const draft = await request('/staff/lessons/' + day1.id + '/quizzes', 201, { method: 'POST', token: facultyToken, data: { title: 'Historical version fixture', durationSeconds: 600, passPercent: 70, maxAttempts: 3, required: false, questions: [first, secondQuestion] } });
  revisionQuizId = draft.data.id;
  const revisionPath = '/learning/quizzes/' + revisionQuizId + '/start';
  const before = await request(revisionPath, 200, { method: 'POST', token });
  assert.equal(before.data.quiz.questions[0].difficulty, 'FOUNDATION');
  await request('/staff/quizzes/' + revisionQuizId, 200, { method: 'PATCH', token: facultyToken, data: { questions: [{ ...first, text: 'Which color is visible in the revised fixture?' }, secondQuestion] } });
  const resumed = await request(revisionPath, 200, { method: 'POST', token });
  assert.deepEqual(resumed.data.quiz.questions, before.data.quiz.questions);
  const originalAnswers = Object.fromEntries(resumed.data.quiz.questions.map((question: { id: string; options: { id: string }[] }, index: number) => [question.id, question.options[index].id]));
  const graded = await request('/learning/quiz-attempts/' + resumed.data.attempt.id + '/submit', 200, { method: 'POST', token, data: { answers: originalAnswers } });
  assert.equal(graded.data.score, 100);
  const review = await request('/learning/quiz-attempts/' + resumed.data.attempt.id, 200, { token });
  assert.equal('correct' in review.data.quiz.questions[0].options[0], false);
  assert.equal('explanation' in review.data.quiz.questions[0], false);
  assert.equal(review.data.quiz.questions[0].text, first.text);

  const quizzes = await db.quiz.findMany({ where: { lessonId: { in: [day1.id, day2.id] }, required: true }, include: { questions: { include: { options: true } } } });
  for (const quiz of quizzes) {
    const start = await request('/learning/quizzes/' + quiz.id + '/start', 200, { method: 'POST', token });
    assert.equal('correct' in start.data.quiz.questions[0].options[0], false);
    const answers = Object.fromEntries(quiz.questions.filter(question => question.revision === quiz.revision).map(question => [question.id, question.options.find(option => option.correct)!.id]));
    const result = await request('/learning/quiz-attempts/' + start.data.attempt.id + '/submit', 200, { method: 'POST', token, data: { answers } });
    assert.equal(result.data.score, 100);
  }
  await request('/learning/lessons/' + day2.id + '/progress', 200, { method: 'PUT', token });
  const certificate = await request('/learning/certificates/' + createdCourse.id, 201, { method: 'POST', token });
  const certificateId = certificate.data.id;
  await request('/certificates/' + certificateId, 200);
  const pdf = await request('/learning/certificates/' + certificateId + '/pdf', 200, { token });
  assert.equal(pdf.data.subarray(0, 5).toString(), '%PDF-');
  await request('/staff/certificates/' + certificateId, 200, { method: 'PATCH', token: adminToken, data: { revoked: true } });
  await request('/certificates/' + certificateId, 404);

  // Revoke access without deleting enrollment, progress, or course records.
  const revokePath = '/staff/enrollments/' + assignment.data.id + '/revoke';
  await request(revokePath, 403, { method: 'POST', token: facultyToken });
  await request(revokePath, 204, { method: 'POST', token: adminToken });
  await request(revokePath, 204, { method: 'POST', token: adminToken });
  await request('/learning/lessons/' + day1.id, 404, { token });
  await request('/studio/courses/' + createdCourse.id + '/resources', 404, { token });
  await request('/learning/courses/' + createdCourse.id + '/enroll', 403, { method: 'POST', token });
  assert.equal((await request('/learning/courses', 200, { token })).data.some((c: { id: string }) => c.id === createdCourse.id), false);
  assert.ok(await db.lessonProgress.findUnique({ where: { studentId_lessonId: { studentId, lessonId: day1.id } } }));
  const restoredEnrollment = await request('/staff/enrollments', 200, {
    method: 'POST', token: adminToken, data: { courseId: createdCourse.id, studentId },
  });
  assert.equal(restoredEnrollment.data.id, assignment.data.id);
  assert.equal(restoredEnrollment.data.revokedAt, null);
  await request('/learning/lessons/' + day1.id, 200, { token });

  await request('/staff/courses/' + createdCourse.id, 200, { method: 'PATCH', token: adminToken, data: { published: false } });
  assert.deepEqual((await request('/learning/enrollment-status', 200, { token })).data, { pending: 1, locked: 0 });
  await request('/learning/lessons/' + day1.id, 404, { token });
  assert.ok(await db.enrollment.findUnique({ where: { id: assignment.data.id } }));

  // Archiving hides course from public and student portals
  await request('/staff/courses/' + createdCourse.id, 200, { method: 'PATCH', token: adminToken, data: { archived: true } });
  assert.equal((await request('/courses', 200)).data.some((c: { id: string }) => c.id === createdCourse.id), false);
  assert.equal((await request('/learning/courses', 200, { token })).data.some((c: { id: string }) => c.id === createdCourse.id), false);

  await request('/auth/logout', 204, { method: 'POST', cookie: updated.cookie });
  await request('/auth/refresh', 401, { method: 'POST', cookie: updated.cookie });
});
