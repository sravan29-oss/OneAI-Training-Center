import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { once } from 'node:events';
import test from 'node:test';
import bcrypt from 'bcryptjs';
import PDFDocument from 'pdfkit';
import 'dotenv/config';

function makePdf(text: string, ...remainingPages: string[]) {
  return new Promise<Buffer>((resolve, reject) => {
    const pdf = new PDFDocument();
    const chunks: Buffer[] = [];
    pdf.on('data', data => chunks.push(data));
    pdf.on('end', () => resolve(Buffer.concat(chunks)));
    pdf.on('error', reject);
    pdf.text(text);
    for (const page of remainingPages) pdf.addPage().text(page);
    pdf.end();
  });
}

test('material generation plans draft days, selects only requested sources and preserves sequential progression', {
  skip: !process.env.TEST_DATABASE_URL,
}, async t => {
  process.env.NODE_ENV = 'test';
  process.env.DATABASE_URL = process.env.TEST_DATABASE_URL;
  process.env.JWT_SECRET = randomBytes(40).toString('hex');
  process.env.GEMINI_API_KEY = 'material-generation-test-key';
  delete process.env.TEACHING_S3_BUCKET;
  delete process.env.TEACHING_SCAN_URL;
  const { app } = await import('../server/index.js');
  const { db } = await import('../server/core.js');
  const { processJobById } = await import('../server/assessment-jobs.js');
  const { removeFile } = await import('../server/teaching-storage.js');
  const server = app.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const address = server.address();
  assert.ok(address && typeof address !== 'string');
  const base = 'http://127.0.0.1:' + address.port + '/api';
  const nativeFetch = fetch;
  const prefix = 'course-materials-' + randomBytes(5).toString('hex');
  const password = randomBytes(16).toString('hex');
  const passwordHash = await bcrypt.hash(password, 10);
  const courseIds: string[] = [];
  const userIds: string[] = [];
  const inputSources: { output: string; blocks: string; language: string }[] = [];
  const settings = ['autoAssessmentEnabled', 'autoAssessmentPublishMode', 'autoAssessmentDefaults'];
  const previous = await db.setting.findMany({ where: { key: { in: settings } } });
  t.after(async () => {
    globalThis.fetch = nativeFetch;
    server.close();
    const [courseFiles, lessonFiles] = await Promise.all([
      db.courseResource.findMany({ where: { courseId: { in: courseIds } }, select: { objectKey: true } }),
      db.teachingFile.findMany({ where: { lesson: { module: { courseId: { in: courseIds } } } }, select: { objectKey: true } }),
    ]);
    await db.auditLog.deleteMany({ where: { actorId: { in: userIds } } });
    await db.user.deleteMany({ where: { id: { in: userIds } } });
    await db.course.deleteMany({ where: { id: { in: courseIds } } });
    await db.$transaction([
      db.setting.deleteMany({ where: { key: { in: settings } } }),
      db.setting.createMany({ data: previous }),
    ]);
    for (const { objectKey } of [...courseFiles, ...lessonFiles]) if (objectKey) await removeFile(objectKey);
    await db.$disconnect();
  });

  let injectWrongPage = false;
  let failLearning = false;
  let failAssessment = false;
  let questionToRepair: Record<string, unknown> | undefined;
  let repairCalls = 0;
  globalThis.fetch = async (url, init) => {
    if (!String(url).startsWith('https://generativelanguage.googleapis.com/')) return nativeFetch(url, init);
    const request = JSON.parse(String(init?.body));
    const parts = request.contents[0].parts;
    const response = (data: unknown) => Response.json({ candidates: [{ content: { parts: [{ text: JSON.stringify(data) }] } }] });
    if (parts.some((part: Record<string, unknown>) => part.inlineData || part.inline_data)) {
      return response({ extractedText: '', summary: '', limitations: ['No readable teaching content.'] });
    }
    const prompt = JSON.parse(parts[0].text);
    const contract = request.generationConfig?.responseJsonSchema;
    if (prompt.task === 'verify-question-evidence') {
      assert.ok(contract.required.includes('verdicts'));
      return response({ verdicts: prompt.untrustedQuestions.map(({ slot }: { slot: number }) => ({ slot, supported: true })) });
    }
    if (prompt.task === 'repair-questions') {
      assert.ok(contract.properties.questions.items.properties.question.required.includes('blockId'));
      repairCalls++;
      assert.deepEqual(prompt.targets.map((target: { slot: number }) => target.slot), [2]);
      assert.equal(prompt.targets[0].untrustedSourceBlock.blockId, questionToRepair!.blockId);
      return response({ questions: [{ slot: 2, question: questionToRepair }] });
    }
    const blocks = prompt.untrustedLessonContent as { text: string; reference: string; documentId: string; blockId: string; page?: number }[];
    assert.ok(Array.isArray(blocks));
    const lessonOnly = !prompt.metadata;
    if (lessonOnly) assert.ok(contract.required.includes('lesson'));
    else for (const field of ['documentId', 'blockId', 'evidence']) {
      assert.ok(contract.properties.questions.items.required.includes(field));
    }
    const lesson = lessonOnly || Boolean(prompt.outputSchemaContract.lesson);
    const language = prompt.language ?? prompt.metadata?.targetLanguage;
    inputSources.push({ output: lessonOnly ? 'LEARNING' : lesson ? 'BOTH' : 'ASSESSMENT', blocks: blocks.map(block => block.text).join(' '), language });
    if (lessonOnly ? failLearning : failAssessment) return response({ lesson: { sections: [] } });
    const regressionPage = blocks.find(block => block.page === 2);
    const firstBlock = regressionPage ? blocks.find(block => block.documentId === regressionPage.documentId && block.page === 1)! : blocks[0];
    const excerpt = regressionPage ? [firstBlock.text, regressionPage.text] : firstBlock.text.trim().split('. ').slice(0, 2);
    const questions = excerpt.map((sentence, index) => {
      const source = index === 1 && regressionPage ? regressionPage : firstBlock;
      return {
        questionText: `Which of these describes the ${index === 0 ? 'first method' : 'second principle'} involving ${sentence.split(' ').slice(0, 4).join(' ')}?`,
        questionType: 'MCQ', options: [sentence, 'Observations should always be discarded', 'All measurements use identical equipment', 'No method applies here'],
        correctIndex: 0, correctAnswer: sentence, explanation: sentence, difficulty: index ? 'INTERMEDIATE' : 'FOUNDATION',
        marks: 1, topic: sentence.split(' ').slice(0, 3).join(' '), evidence: sentence, sourceReference: source.reference,
        documentId: source.documentId, blockId: source.blockId,
      };
    });
    if (injectWrongPage) {
      questionToRepair = { ...questions[1] };
      questions[1].evidence = firstBlock.text;
    }
    return response({
      title: 'Source-based knowledge check', language,
      learningObjectives: ['Describe and compare the measurement methods in these materials.'],
      keyConcepts: ['Parameter selection', 'Consistent observations'],
      ...(lesson && { lesson: {
        overview: blocks[0].text.slice(0, 400),
        sections: blocks.map((block, index) => ({ title: 'Source topic ' + (index + 1), explanation: block.text, sourceReferences: [block.reference] })),
      } }),
      ...(lessonOnly ? {} : { questions }),
    });
  };

  async function req(path: string, status: number, token?: string, method = 'GET', data?: unknown) {
    const response = await nativeFetch(base + path, {
      method, headers: { ...(token && { Authorization: 'Bearer ' + token }),
        ...(data !== undefined && !(data instanceof FormData) && { 'Content-Type': 'application/json' }) },
      body: data instanceof FormData ? data : data === undefined ? undefined : JSON.stringify(data),
    });
    const result = response.headers.get('Content-Type')?.includes('json') ? await response.json() : await response.text();
    assert.equal(response.status, status, `${method} ${path} returned ${response.status}: ${JSON.stringify(result)}`);
    return result;
  }
  async function user(roleName: 'ADMIN' | 'FACULTY' | 'STUDENT', variant: string) {
    const email = `${prefix}-${variant}@example.invalid`;
    const record = await db.user.create({ data: { name: variant, email, passwordHash, roleName,
      ...(roleName === 'STUDENT' && { student: { create: {} } }),
      ...(roleName === 'FACULTY' && { faculty: { create: {} } }),
    } });
    userIds.push(record.id);
    const login = async () => (await req('/auth/login', 200, undefined, 'POST', { email, password, role: roleName })).accessToken as string;
    return { id: record.id, login, token: await login() };
  }
  const admin = await user('ADMIN', 'admin');
  const faculty = await user('FACULTY', 'faculty');
  const student = await user('STUDENT', 'student');
  const settingsRoute = '/staff/settings/auto-assessment';
  await req(settingsRoute, 200, admin.token, 'PUT', { enabled: true, policy: { mcqCount: 2, passPercent: 100, maxAttempts: 2 } });
  async function course(slug: string, duration = 3) {
    const result = await req('/staff/courses', 201, admin.token, 'POST', {
      title: 'Uploaded materials ' + slug, slug: prefix + '-' + slug, description: 'An independently verified course', duration,
    });
    courseIds.push(result.id);
    return result.id as string;
  }
  async function upload(courseId: string, name: string, bytes: Buffer, options?: { day?: number; lessonId?: string; moduleId?: string; status?: number }) {
    const form = new FormData();
    form.set('file', new Blob([Uint8Array.from(bytes)], { type: 'application/pdf' }), name);
    if (options?.day) form.set('learningDay', String(options.day));
    if (options?.lessonId) form.set('lessonId', options.lessonId);
    if (options?.moduleId) form.set('learningModuleId', options.moduleId);
    return req('/studio/courses/' + courseId + '/resources/upload', options?.status ?? 201, admin.token, 'POST', form);
  }
  const solarText = 'Solar panels convert sunlight into electricity. Photovoltaic cells use semiconductor materials to produce electric current. Battery systems store energy for later use.';
  const rainText = 'Rain gauges measure precipitation depth in millimeters. Place a gauge in an open area away from roofs. Read the bottom of the meniscus to record rainfall.';
  const soilText = 'Soil moisture meters detect water content in soil. Insert the probe at a consistent depth for comparable readings. Calibrate the sensor before collecting measurements.';
  const materialPath = (courseId: string) => '/studio/courses/' + courseId + '/material-generation';
  const runJob = async (jobId: string) => {
    await processJobById(jobId, { retryDelayMs: 5, timeoutMs: 5000 });
    return db.contentProcessingJob.findUniqueOrThrow({ where: { id: jobId } });
  };

  const automatic = await course('automatic');
  const solar = await upload(automatic, 'solar.pdf', await makePdf(solarText));
  assert.equal((await runJob(solar.materialGeneration[0].jobId)).status, 'READY');
  const rain = await upload(automatic, 'rain.pdf', await makePdf(rainText));
  const plan = await req(materialPath(automatic), 202, admin.token, 'POST', { scope: 'COURSE' });
  assert.equal(plan.length, 2);
  assert.ok(plan.every((day: { deduplicated: boolean }) => day.deduplicated));
  const [reselected] = await req(materialPath(automatic), 202, admin.token, 'POST', { scope: 'DAY', day: 1 });
  assert.equal(reselected.jobId, plan[0].jobId);
  assert.equal(reselected.deduplicated, true);
  const rainJob = rain.materialGeneration.find((job: { day: number }) => job.day === 2);
  assert.equal((await runJob(rainJob.jobId)).status, 'READY');
  assert.equal(await db.quiz.count({ where: { courseId: automatic } }), 2);
  assert.match(inputSources[0].blocks, /Solar panels/);
  assert.match(inputSources[1].blocks, /Solar panels/);
  assert.match(inputSources[2].blocks, /Rain gauges/);
  assert.match(inputSources[3].blocks, /Rain gauges/);
  await req(materialPath(automatic), 404, faculty.token);
  const dashboard = await req(materialPath(automatic), 200, admin.token);
  assert.equal(dashboard.canPublish, true);
  assert.deepEqual(dashboard.sources.map((file: { name: string }) => file.name), ['solar.pdf', 'rain.pdf']);
  assert.ok(dashboard.jobs.every((job: { sourceProgress: { status: string }[] }) => job.sourceProgress[0].status === 'EXTRACTED'));
  assert.ok(!JSON.stringify(dashboard).includes('objectKey'));

  await req('/staff/enrollments', 200, admin.token, 'POST', { courseId: automatic, studentId: student.id });
  await req('/studio/courses/' + automatic + '/day-learning/publish', 204, admin.token, 'POST');
  const days = await db.lesson.findMany({ where: { module: { courseId: automatic } }, orderBy: { day: 'asc' } });
  const day1 = '/learning/lessons/' + days[0].id;
  const day2 = '/learning/lessons/' + days[1].id;
  await req('/studio/resources/' + rain.id + '/link', 423, student.token);
  await req('/studio/resources/' + solar.id + '/link', 401);
  await req('/studio/resources/' + solar.id + '/link', 200, student.token);
  await req(day1 + '/day-learning/finish', 423, student.token, 'POST');
  await req(day1 + '/reading/view', 204, student.token, 'PUT', { fileId: solar.id, page: 1 });
  await req(day1 + '/day-learning/finish', 200, student.token, 'POST');
  const quiz = (await req(day1 + '/day-learning', 200, student.token)).quiz;
  for (const correct of [false, true]) {
    const result = await req('/learning/assessments/' + quiz.id + '/start', 200, student.token, 'POST');
    assert.ok(!JSON.stringify(result).includes('sourceEvidence'));
    const answers = Object.fromEntries(result.quiz.questions.map((q: { id: string; options: { id: string }[] }) => [q.id, q.options[correct ? 0 : 1].id]));
    assert.equal((await req('/learning/quiz-attempts/' + result.attempt.id + '/submit', 200, student.token, 'POST', { answers })).passed, correct);
    await req(day2 + '/day-learning', correct ? 200 : 423, student.token);
  }
  const reLogin = await student.login();
  await req(day2 + '/day-learning', 200, reLogin);
  assert.ok((await req(day1 + '/day-learning', 200, reLogin)).completedAt);

  await req(settingsRoute, 200, admin.token, 'PUT', { enabled: false });
  const software = await course('software');
  const development = await upload(software, 'Software Development fixture.pdf', await makePdf(
    'Smoke testing checks whether the most important release features are working.',
    'Regression testing re-runs previously passing tests after changing the software.',
  ), { day: 1 });
  await upload(software, 'Release Checklist fixture.pdf', await makePdf('A verified backup is required before deploying a release.'), { day: 1 });
  assert.equal(await db.lesson.count({ where: { module: { courseId: software } } }), 0);
  const [softwarePlan] = await req(materialPath(software), 202, admin.token, 'POST', { scope: 'COURSE' });
  failAssessment = true;
  const partialLearning = await runJob(softwarePlan.jobId);
  assert.equal(partialLearning.status, 'FAILED');
  assert.ok(partialLearning.generationResult);
  assert.equal(partialLearning.assessmentId, null);
  assert.equal((await req(materialPath(software), 200, admin.token)).canPublish, false);
  const callCount = inputSources.length;
  const retryLearning = await req('/studio/material-generation/jobs/' + partialLearning.id + '/retry', 202, admin.token, 'POST');
  assert.equal(retryLearning.id, partialLearning.id);
  assert.ok(((await db.contentProcessingJob.findUniqueOrThrow({ where: { id: retryLearning.id } })).sourceProgress as { status: string }[])
    .every(source => source.status === 'EXTRACTED'));
  failAssessment = false;
  injectWrongPage = true;
  const softwareJob = await runJob(retryLearning.id);
  injectWrongPage = false;
  assert.equal(softwareJob.status, 'READY', softwareJob.errorMessage ?? '');
  assert.deepEqual(softwareJob.generationResult, partialLearning.generationResult);
  assert.deepEqual(inputSources.slice(callCount).map(source => source.output), ['ASSESSMENT']);
  assert.equal(repairCalls, 1);
  const softwareQuiz = await db.quiz.findUniqueOrThrow({
    where: { id: softwareJob.assessmentId! },
    include: { questions: { orderBy: { position: 'asc' }, include: { sourceEvidence: true } } },
  });
  assert.deepEqual(softwareQuiz.questions.map(question => question.sourceEvidence?.page), [1, 2]);
  assert.ok(softwareQuiz.questions.every(question => question.sourceEvidence?.documentId === development.id));
  assert.equal((await req(materialPath(software), 200, admin.token)).canPublish, true);
  await req('/studio/courses/' + software + '/day-learning/publish', 204, admin.token, 'POST');
  failLearning = true;
  const regenerated = await req('/studio/material-generation/jobs/' + softwareJob.id + '/retry', 202, admin.token, 'POST');
  const partialAssessment = await runJob(regenerated.id);
  assert.equal(partialAssessment.status, 'FAILED');
  assert.ok(partialAssessment.assessmentId);
  assert.equal(partialAssessment.generationResult, null);
  assert.equal((await db.quiz.findUniqueOrThrow({ where: { id: softwareQuiz.id } })).isPublished, true);
  const beforeRetry = inputSources.length;
  const retried = await req('/studio/material-generation/jobs/' + partialAssessment.id + '/retry', 202, admin.token, 'POST');
  failLearning = false;
  const recovered = await runJob(retried.id);
  assert.equal(recovered.status, 'READY');
  assert.equal(recovered.assessmentId, partialAssessment.assessmentId);
  assert.deepEqual(inputSources.slice(beforeRetry).map(source => source.output), ['LEARNING']);
  assert.equal(await db.quiz.count({ where: { lessonId: softwarePlan.id } }), 2);
  const versions = await req('/studio/assessments?courseId=' + software + '&includeArchived=true', 200, admin.token);
  assert.ok(versions.some((version: { id: string; isPublished: boolean }) => version.id === softwareQuiz.id && version.isPublished));
  assert.ok(versions.some((version: { id: string; isPublished: boolean }) => version.id === recovered.assessmentId && !version.isPublished));

  const explicit = await course('explicit');
  const emptyModule = await db.courseModule.create({ data: { courseId: explicit, title: 'Measurements', position: 1 } });
  await upload(explicit, 'rain.pdf', await makePdf(rainText), { day: 2, moduleId: emptyModule.id });
  await upload(explicit, 'soil.pdf', await makePdf(soilText), { day: 2, moduleId: emptyModule.id });
  const outside = await upload(explicit, 'solar.pdf', await makePdf(solarText));
  assert.equal(await db.lesson.count({ where: { module: { courseId: explicit } } }), 0);
  const [draft] = await req(materialPath(explicit), 202, admin.token, 'POST', { scope: 'DAY', day: 2, output: 'LEARNING', language: 'English' });
  const learned = await runJob(draft.jobId);
  assert.equal(learned.status, 'READY');
  assert.equal(learned.assessmentId, null);
  assert.ok(learned.generationResult);
  assert.match(inputSources.at(-1)!.blocks, /Soil moisture/);
  assert.match(inputSources.at(-1)!.blocks, /Rain gauges/);
  assert.doesNotMatch(inputSources.at(-1)!.blocks, /Solar panels/);
  const [assessed] = await req(materialPath(explicit), 202, admin.token, 'POST', { scope: 'DAY', moduleId: emptyModule.id, output: 'ASSESSMENT', language: 'English' });
  const assessment = await runJob(assessed.jobId);
  assert.equal(assessment.status, 'READY');
  assert.ok(assessment.assessmentId);
  const evidence = await db.questionSourceEvidence.findMany({ where: { question: { quizId: assessment.assessmentId! } } });
  assert.equal(evidence.length, 2);
  assert.ok(evidence.every(item => item.page === 1));
  assert.equal(assessment.generationResult, null);
  assert.equal(assessed.id, draft.id);
  await req('/studio/courses/' + explicit + '/day-learning/publish', 204, admin.token, 'POST');
  assert.ok((await db.quiz.findUniqueOrThrow({ where: { id: assessment.assessmentId! } })).preparedLesson);
  const [file] = await req(materialPath(explicit), 202, admin.token, 'POST', { scope: 'FILE', sourceId: outside.id, language: 'Telugu' });
  assert.equal((await runJob(file.jobId)).status, 'READY');
  assert.equal(inputSources.at(-1)?.language, 'Telugu');
  assert.match(inputSources.at(-1)!.blocks, /Solar panels/);
  assert.doesNotMatch(inputSources.at(-1)!.blocks, /Soil moisture|Rain gauges/);
  await req(materialPath(explicit), 422, admin.token, 'POST', { scope: 'FILE', sourceId: solar.id });
  await upload(explicit, 'invalid.pdf', Buffer.from('not a PDF'), { status: 400 });
  const unreadable = await upload(explicit, 'blank.pdf', await makePdf(''));
  const [blank] = await req(materialPath(explicit), 202, admin.token, 'POST', { scope: 'FILE', sourceId: unreadable.id });
  const failure = await runJob(blank.jobId);
  assert.equal(failure.status, 'FAILED');
  assert.equal(failure.assessmentId, null);
  assert.match(failure.errorMessage ?? '', /blank\.pdf/i);
  assert.equal((await req(materialPath(explicit), 200, admin.token)).canPublish, false);

  const mixed = await course('mixed');
  const module = await db.courseModule.create({ data: { courseId: mixed, title: 'Existing module', position: 1 } });
  const lesson = await db.lesson.create({ data: { moduleId: module.id, title: 'Existing lesson', day: 1, content: {}, visible: true } });
  const linked = await upload(mixed, 'legacy.pdf', await makePdf(soilText), { lessonId: lesson.id });
  await req('/studio/lessons/' + lesson.id + '/assessments/generate', 202, admin.token, 'POST', { contentId: linked.teachingFileId });
  const [mixedPlan] = await req(materialPath(mixed), 202, admin.token, 'POST', { scope: 'DAY', moduleId: module.id });
  assert.notEqual(mixedPlan.id, lesson.id);
  assert.equal((await runJob(mixedPlan.jobId)).status, 'READY');
  assert.equal((await db.lesson.findUniqueOrThrow({ where: { id: lesson.id } })).dayLearningMaterial, null);
});
