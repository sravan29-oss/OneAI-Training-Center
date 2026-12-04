import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { once } from 'node:events';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import bcrypt from 'bcryptjs';
import PDFDocument from 'pdfkit';
import 'dotenv/config';

function makePdf(text: string) {
  return new Promise<Buffer>((resolve, reject) => {
    const pdf = new PDFDocument();
    const chunks: Buffer[] = [];
    pdf.on('data', data => chunks.push(data));
    pdf.on('end', () => resolve(Buffer.concat(chunks)));
    pdf.on('error', reject);
    pdf.text(text);
    pdf.end();
  });
}

test('three source-grounded days preserve student progression, failures, retries and revisions', {
  skip: !process.env.TEST_DATABASE_URL,
}, async t => {
  process.env.NODE_ENV = 'test';
  process.env.DATABASE_URL = process.env.TEST_DATABASE_URL;
  process.env.JWT_SECRET = randomBytes(40).toString('hex');
  process.env.GEMINI_API_KEY = 'day-learning-test';
  delete process.env.TEACHING_S3_BUCKET;
  delete process.env.TEACHING_SCAN_URL;
  const { app } = await import('../server/index.js');
  const { db } = await import('../server/core.js');
  const { runPendingJobsOnce, processJobById } = await import('../server/assessment-jobs.js');
  const { removeFile } = await import('../server/teaching-storage.js');
  const settingKeys = ['autoAssessmentEnabled', 'autoAssessmentPublishMode', 'autoAssessmentDefaults'];
  const savedSettings = await db.setting.findMany({ where: { key: { in: settingKeys } } });
  const server = app.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const address = server.address();
  assert.ok(address && typeof address !== 'string');
  const base = 'http://127.0.0.1:' + address.port + '/api';
  const fetchOriginal = fetch;
  const suffix = 'day-learning-' + randomBytes(5).toString('hex');
  const password = randomBytes(16).toString('hex');
  const passwordHash = await bcrypt.hash(password, 10);
  const users: string[] = [];
  let courseId = '';
  let invalidEvidence = false;
  const receivedSources = new Map<number, string>();
  const logoDescription = 'One AI Training Center uses a geometric logo and brand lettering. The visual identity uses a dark background and contrasting bright colors.';
  const text = 'Solar panels convert sunlight into electricity. A photovoltaic cell uses semiconductor material to convert photons to electric current. A battery stores electrical energy for later use.';
  const transcript = 'Compost piles need air and moisture. Aerobic microbes decompose organic material in the presence of oxygen. Turning a pile introduces air and redistributes moisture.';
  const resourceText = 'The sample report uses measurement and comparison. Comparing repeated observations helps identify patterns. Recording measurements in consistent units makes results easier to evaluate.';
  const inputs = [text, transcript, resourceText];

  t.after(async () => {
    globalThis.fetch = fetchOriginal;
    server.close();
    const files = courseId ? await db.teachingFile.findMany({ where: { lesson: { module: { courseId } } }, select: { objectKey: true } }) : [];
    await db.auditLog.deleteMany({ where: { actorId: { in: users } } });
    await db.$transaction([
      db.setting.deleteMany({ where: { key: { in: settingKeys } } }),
      db.setting.createMany({ data: savedSettings }),
    ]);
    await db.user.deleteMany({ where: { id: { in: users } } });
    if (courseId) await db.course.deleteMany({ where: { id: courseId } });
    for (const file of files) await removeFile(file.objectKey);
    await db.$disconnect();
  });

  const release = 'a'.repeat(40);
  const oldRelease = process.env.RENDER_GIT_COMMIT;
  try {
    process.env.RENDER_GIT_COMMIT = release;
    const health = await fetchOriginal(base + '/health');
    assert.equal(health.status, 200);
    assert.equal(health.headers.get('X-Release-Commit'), release);
  } finally {
    if (oldRelease === undefined) delete process.env.RENDER_GIT_COMMIT;
    else process.env.RENDER_GIT_COMMIT = oldRelease;
  }

  let multimediaExtractions = 0;
  globalThis.fetch = async (url, init) => {
    if (!String(url).startsWith('https://generativelanguage.googleapis.com/')) return fetchOriginal(url, init);
    const body = JSON.parse(String(init?.body));
    const parts = body.contents[0].parts;
    const modelResponse = (value: unknown) => Response.json({ candidates: [{ content: { parts: [{ text: JSON.stringify(value) }] } }] });
    if (parts.some((part: Record<string, unknown>) => part.inlineData || part.inline_data)) {
      multimediaExtractions++;
      return modelResponse({ extractedText: logoDescription, summary: '', limitations: [] });
    }
    const prompt = JSON.parse(parts[0].text);
    if (prompt.task === 'verify-question-evidence') {
      return modelResponse({ verdicts: prompt.untrustedQuestions.map(({ slot }: { slot: number }) => ({ slot, supported: true })) });
    }
    if (prompt.task === 'repair-questions' || prompt.task === 'replace-questions') return modelResponse({ questions: [] });
    const day = (prompt.metadata?.lessonDay ?? prompt.day) as number;
    const blocks = prompt.untrustedLessonContent as { text: string; reference: string; documentId: string; blockId: string }[];
    const allText = blocks.map(block => block.text).join(' ');
    receivedSources.set(day, allText);
    const source = blocks.find(block => block.text.includes(inputs[day - 1].split('. ')[0]));
    assert.ok(source, `Day ${day} must include actual source text`);
    const sentences = inputs[day - 1].split('. ');
    return modelResponse({
      title: `Day ${day} knowledge check`, language: 'English',
      learningObjectives: ['Explain the main process shown in the source material.'],
      keyConcepts: [sentences[0]],
      lesson: { overview: sentences.join('. '), sections: blocks.map((block, index) => ({
        title: `Source topic ${index + 1}`, explanation: block.text.slice(0, 400), sourceReferences: [block.reference],
      })) },
      questions: sentences.slice(0, 2).map((sentence, index) => ({
        questionText: `Which statement describes the ${index === 0 ? 'main process' : 'supporting mechanism'} involving ${sentence.split(' ').slice(0, 4).join(' ')}?`,
        questionType: 'MCQ', options: [sentence, 'Energy is destroyed when it is observed', 'Measurements are unnecessary', 'No process is described'],
        correctIndex: 0, correctAnswer: sentence, explanation: sentence,
        difficulty: index ? 'INTERMEDIATE' : 'FOUNDATION', marks: 1, topic: sentence.split(' ').slice(0, 3).join(' '),
        documentId: source.documentId, blockId: source.blockId,
        evidence: invalidEvidence ? 'This sentence was invented outside the source.' : sentence,
      })),
    });
  };

  async function request(path: string, status: number, token?: string, method = 'GET', data?: unknown) {
    const response = await fetchOriginal(base + path, {
      method,
      headers: { ...(token && { Authorization: 'Bearer ' + token }),
        ...(data !== undefined && !(data instanceof FormData) && { 'Content-Type': 'application/json' }) },
      body: data instanceof FormData ? data : data === undefined ? undefined : JSON.stringify(data),
    });
    const content = response.headers.get('Content-Type')?.includes('json') ? await response.json() : await response.text();
    assert.equal(response.status, status, `${method} ${path} returned ${response.status}: ${JSON.stringify(content)}`);
    return content;
  }

  async function makeUser(roleName: 'ADMIN' | 'FACULTY' | 'STUDENT', name: string) {
    const email = `${suffix}-${name}@example.invalid`;
    const user = await db.user.create({ data: {
      email, roleName, name, passwordHash,
      ...(roleName === 'STUDENT' && { student: { create: {} } }),
      ...(roleName === 'FACULTY' && { faculty: { create: {} } }),
    } });
    users.push(user.id);
    const login = async () => (await request('/auth/login', 200, undefined, 'POST', { email, password, role: roleName })).accessToken;
    return { id: user.id, login, token: await login() as string };
  }

  const admin = await makeUser('ADMIN', 'admin');
  const faculty = await makeUser('FACULTY', 'faculty');
  const unrelatedFaculty = await makeUser('FACULTY', 'other-faculty');
  const student = await makeUser('STUDENT', 'student');
  const otherStudent = await makeUser('STUDENT', 'other-student');
  const course = await request('/staff/courses', 201, admin.token, 'POST', {
    title: 'Source-grounded day course', slug: suffix, description: 'PDF, video and image learning materials.', objectives: 'Work from original source material.', duration: 3,
  });
  courseId = course.id;
  await request('/staff/courses/' + course.id + '/faculty', 204, admin.token, 'POST', { facultyId: faculty.id });
  for (const learner of [student, otherStudent]) {
    await request('/staff/enrollments', 200, admin.token, 'POST', { courseId, studentId: learner.id, facultyId: faculty.id });
  }
  await request('/staff/settings/auto-assessment', 200, admin.token, 'PUT', { enabled: true, publishMode: 'ADMIN_REVIEW' });
  const coursePath = '/studio/courses/' + courseId + '/day-learning';
  const videoUrl = 'https://www.youtube.com/watch?v=aqz-KE-bpKQ';
  const configuration = {
    policy: { questionCount: 2, passPercent: 100, maxAttempts: 2, pdfMinPages: 1, videoMinPercent: 80 },
    days: [
      { title: 'Solar energy', material: { description: 'Solar generation in practice.' } },
      { title: 'Compost', material: { videos: [{ url: videoUrl, transcript }] } },
      { title: 'Measurement', material: { objectives: 'Observe and compare.' } },
    ],
  };
  await request(coursePath, 404, unrelatedFaculty.token, 'PUT', configuration);
  const days = await request(coursePath, 200, faculty.token, 'PUT', { ...configuration, deferGeneration: true });
  const [day1, day2, day3] = days.map((day: { id: string }) => day.id);
  const upload = async (day: string, bytes: Buffer, name: string, mime: string, status: number) => {
    const form = new FormData();
    form.set('file', new Blob([Uint8Array.from(bytes)], { type: mime }), name);
    form.set('deferGeneration', 'true');
    return request('/studio/lessons/' + day + '/files', status, faculty.token, 'POST', form);
  };
  const firstPdf = await makePdf(text);
  const file1 = await upload(day1, firstPdf, 'solar.pdf', 'application/pdf', 201);
  const duplicate = await upload(day1, firstPdf, 'solar-copy.pdf', 'application/pdf', 200);
  assert.equal(duplicate.id, file1.id);
  const file3 = await upload(day3, await makePdf(resourceText), 'measurement.pdf', 'application/pdf', 201);
  await upload(day3, await readFile('public/one-ai-social.png'), 'training-center.png', 'image/png', 201);
  await request(coursePath, 200, faculty.token, 'PUT', configuration);
  await request(coursePath, 200, faculty.token, 'PUT', configuration);
  assert.equal(await db.contentProcessingJob.count({ where: { courseId } }), 3);
  await request(coursePath + '/publish', 403, faculty.token, 'POST');
  await request(coursePath + '/publish', 409, admin.token, 'POST');
  await runPendingJobsOnce({ retryDelayMs: 5, timeoutMs: 5000 });
  const review = await request(coursePath, 200, faculty.token);
  assert.deepEqual(review.days.map((day: { processingJobs: { status: string }[] }) => day.processingJobs[0].status), ['READY', 'READY', 'READY']);
  assert.match(receivedSources.get(3) ?? '', /geometric logo/);
  assert.match(receivedSources.get(3) ?? '', /repeated\s+observations/);
  assert.equal(review.days[0].processingJobs[0].assessment.isPublished, false);
  await request(coursePath + '/publish', 204, admin.token, 'POST');
  const quizzes = await db.quiz.findMany({ where: { courseId, generationSource: 'AI_DAY' }, orderBy: { lesson: { day: 'asc' } } });
  assert.equal(quizzes.length, 3);
  assert.equal((quizzes[2].sourceManifest as unknown[]).length, 2);

  const lessonPath = (lessonId: string) => '/learning/lessons/' + lessonId + '/day-learning';
  const first = await request(lessonPath(day1), 200, student.token);
  assert.equal(first.quiz, null);
  assert.equal(first.materialsReady, false);
  await request(lessonPath(day1) + '/finish', 423, student.token, 'POST');
  await request('/learning/assessments/' + quizzes[0].id, 423, student.token);
  await request('/learning/assessments/' + quizzes[0].id + '/start', 423, student.token, 'POST');
  await request('/learning/lessons/' + day1 + '/progress', 423, student.token, 'PUT');
  await request(lessonPath(day2), 423, student.token);
  await request('/studio/files/' + file3.id + '/link', 423, student.token);
  await request('/learning/lessons/' + day1 + '/reading/view', 204, student.token, 'PUT', { fileId: file1.id, page: 1 });
  await request(lessonPath(day1) + '/finish', 200, student.token, 'POST');
  assert.equal((await request(lessonPath(day1), 200, student.token)).quiz.id, quizzes[0].id);
  await request(lessonPath(day2), 423, student.token);

  async function attempt(quizId: string, token: string, correct: boolean) {
    const started = await request('/learning/assessments/' + quizId + '/start', 200, token, 'POST');
    const answers = Object.fromEntries(started.quiz.questions.map((question: { id: string; options: { id: string }[] }) => [
      question.id, question.options[correct ? 0 : 1].id,
    ]));
    return request('/learning/quiz-attempts/' + started.attempt.id + '/submit', 200, token, 'POST', { answers });
  }
  assert.equal((await attempt(quizzes[0].id, student.token, false)).passed, false);
  await request(lessonPath(day2), 423, student.token);
  assert.equal((await attempt(quizzes[0].id, student.token, false)).passed, false);
  await request('/learning/assessments/' + quizzes[0].id + '/start', 409, student.token, 'POST');
  assert.equal((await request(lessonPath(day1), 200, student.token)).quiz.attemptsRemaining, 0);
  const enrollment = await db.enrollment.findUniqueOrThrow({ where: { courseId_studentId: { courseId, studentId: student.id } } });
  const resetPath = '/studio/enrollments/' + enrollment.id + '/lessons/' + day1 + '/day-learning/reset';
  await request(resetPath, 404, unrelatedFaculty.token, 'POST', { reason: 'Reviewed learning progress' });
  await request(resetPath, 204, faculty.token, 'POST', { reason: 'Reviewed learning progress' });
  assert.equal((await attempt(quizzes[0].id, student.token, true)).passed, true);

  const freshToken = await student.login();
  const videoDay = await request(lessonPath(day2), 200, freshToken);
  assert.equal(videoDay.videos[0].url, videoUrl);
  assert.equal(videoDay.quiz, null);
  await request(lessonPath(day2) + '/finish', 423, freshToken, 'POST');
  const videoPath = lessonPath(day2) + '/videos/' + encodeURIComponent(videoDay.videos[0].id);
  await request(videoPath, 204, freshToken, 'PUT', { watchedSeconds: 75, durationSeconds: 100 });
  await request(lessonPath(day2) + '/finish', 423, freshToken, 'POST');
  await request(videoPath, 204, freshToken, 'PUT', { watchedSeconds: 82, durationSeconds: 100 });
  await request(lessonPath(day2) + '/finish', 200, freshToken, 'POST');
  await request(lessonPath(day3), 423, freshToken);
  assert.equal((await attempt(quizzes[1].id, freshToken, true)).passed, true);
  await request(lessonPath(day3), 200, freshToken);
  await request(lessonPath(day2), 423, otherStudent.token);
  await request('/learning/lessons/' + day3 + '/reading/view', 204, freshToken, 'PUT', { fileId: file3.id, page: 1 });
  await request(lessonPath(day3) + '/finish', 200, freshToken, 'POST');
  assert.equal((await attempt(quizzes[2].id, freshToken, true)).passed, true);
  assert.ok(await db.auditLog.findFirst({ where: { actorId: student.id, action: 'learning.day_course_completed', target: courseId } }));

  const visibleDay = await db.lesson.findUniqueOrThrow({ where: { id: day1 } });
  await db.lesson.update({ where: { id: day1 }, data: {
    dayLearningMaterial: { ...(visibleDay.dayLearningMaterial as object), description: 'A revised instructor draft.' },
  } });
  const duringDraft = await request(lessonPath(day1), 200, freshToken);
  assert.equal(duringDraft.quiz.id, quizzes[0].id);
  assert.notEqual(duringDraft.preparedLesson.material.description, 'A revised instructor draft.');
  await request('/learning/assessments/' + quizzes[0].id, 200, freshToken);
  invalidEvidence = true;
  const extractedBefore = await db.daySourceExtraction.findMany({ where: { lessonId: day1 }, orderBy: { sourceId: 'asc' } });
  const multimediaBefore = multimediaExtractions;
  assert.ok(extractedBefore.length > 0);
  const broken = await request('/studio/lessons/' + day1 + '/day-learning/regenerate', 202, faculty.token, 'POST');
  await processJobById(broken.id, { retryDelayMs: 5, timeoutMs: 5000 });
  const failed = await db.contentProcessingJob.findUniqueOrThrow({ where: { id: broken.id } });
  assert.equal(failed.status, 'FAILED');
  assert.equal(failed.assessmentId, null);
  assert.match(failed.errorMessage ?? '', /after repair and replacement/);
  assert.deepEqual(failed.generationPhases, {
    learning: { status: 'READY' }, assessment: { status: 'FAILED', error: failed.errorMessage },
  });
  assert.ok(failed.generationResult);
  assert.ok((failed.sourceProgress as { status: string }[]).every(source => source.status === 'EXTRACTED'));
  await request(coursePath + '/publish', 409, admin.token, 'POST');
  assert.ok(await db.notification.findFirst({ where: { userId: faculty.id, message: { contains: course.title } } }));
  invalidEvidence = false;
  const repaired = await request('/studio/lessons/' + day1 + '/day-learning/regenerate', 202, faculty.token, 'POST');
  await processJobById(repaired.id, { retryDelayMs: 5, timeoutMs: 5000 });
  assert.equal((await db.contentProcessingJob.findUniqueOrThrow({ where: { id: repaired.id } })).status, 'READY');
  assert.deepEqual(await db.daySourceExtraction.findMany({ where: { lessonId: day1 }, orderBy: { sourceId: 'asc' } }), extractedBefore);
  assert.equal(multimediaExtractions, multimediaBefore);
  await request(coursePath + '/publish', 204, admin.token, 'POST');
  assert.equal(await db.quizAttempt.count({ where: { quizId: quizzes[0].id, studentId: student.id } }), 3);
  assert.ok((await request(lessonPath(day1), 200, freshToken)).completedAt);
  assert.equal((await request(coursePath + '/students', 200, faculty.token)).length, 2);
});
