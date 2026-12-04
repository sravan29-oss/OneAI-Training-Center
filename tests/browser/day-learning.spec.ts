import { randomBytes } from 'node:crypto';
import { rm } from 'node:fs/promises';
import { resolve } from 'node:path';
import 'dotenv/config';
import bcrypt from 'bcryptjs';
import PDFDocument from 'pdfkit';
import { expect, test, type Page } from '@playwright/test';
import { PrismaClient } from '@prisma/client';
import { PrismaPg } from '@prisma/adapter-pg';

test.use({ actionTimeout: 20_000 });

function pdf(text: string) {
  return new Promise<Buffer>((done, reject) => {
    const document = new PDFDocument();
    const chunks: Buffer[] = [];
    document.on('data', chunk => chunks.push(chunk));
    document.on('end', () => done(Buffer.concat(chunks)));
    document.on('error', reject);
    document.text(text);
    document.end();
  });
}

async function login(page: Page, role: string, email: string, password: string) {
  await page.goto('/login/' + role);
  await page.getByLabel('Email address').fill(email);
  await page.getByLabel('Password', { exact: true }).fill(password);
  await page.getByRole('button', { name: 'Sign in' }).click();
  await expect(page).toHaveURL(/\/app/);
}

test('live Gemini prepares a three-day course, and browser learning unlocks each next day', async ({ page }) => {
  test.skip(process.env.DAY_LEARNING_LIVE_BROWSER !== '1', 'Requires the configured live Gemini API and an isolated test database.');
  test.setTimeout(360_000);
  const db = new PrismaClient({ adapter: new PrismaPg({ connectionString: process.env.DATABASE_URL }) });
  const prefix = 'live-day-learning-' + randomBytes(5).toString('hex');
  const password = randomBytes(16).toString('hex');
  const passwordHash = await bcrypt.hash(password, 10);
  let courseId = '';
  try {
    const admin = await db.user.create({ data: { name: 'Day QA admin', email: prefix + '-admin@example.invalid', passwordHash, roleName: 'ADMIN' } });
    const student = await db.user.create({ data: {
      name: 'Day QA student', email: prefix + '-student@example.invalid', passwordHash, roleName: 'STUDENT', student: { create: {} },
    } });
    const course = await db.course.create({ data: {
      title: 'Live Learning Verification', slug: prefix, description: 'Synthetic course about recording measurements.', duration: 3,
      objectives: 'Collect and compare measurements.', createdById: admin.id, publicVisible: false,
      enrollments: { create: { studentId: student.id } },
    } });
    courseId = course.id;
    await login(page, 'admin', admin.email, password);
    await page.goto('/app/courses/' + course.id);
    await page.getByText('Day-wise AI course setup', { exact: true }).click();
    await page.getByLabel('Questions per assessment').fill('2');
    await page.getByLabel('Passing percentage').fill('100');
    await page.getByLabel('Required video playback (%)').fill('60');
    await page.getByRole('button', { name: 'Add day', exact: true }).click();
    await page.getByRole('button', { name: 'Add day', exact: true }).click();
    const dayGroups = [1, 2, 3].map(day => page.getByRole('group', { name: 'Day ' + day, exact: true }));
    const titles = ['Measurement units', 'Rain gauges', 'Recording observations'];
    for (const [index, title] of titles.entries()) await dayGroups[index].getByLabel('Title', { exact: true }).fill(title);
    const image = await page.evaluate(() => {
      const canvas = document.createElement('canvas');
      canvas.width = 800;
      canvas.height = 480;
      const ctx = canvas.getContext('2d')!;
      ctx.fillStyle = 'white';
      ctx.fillRect(0, 0, canvas.width, canvas.height);
      ctx.fillStyle = 'black';
      ctx.font = '30px sans-serif';
      [
        'OBSERVATION LOG', 'Record the time beside each observation.', 'Use the same measuring unit throughout.',
        'Compare observations to identify patterns.', 'Repeat each measurement and record every result.',
      ].forEach((line, index) => ctx.fillText(line, 40, 65 + index * 75));
      return canvas.toDataURL('image/png').split(',')[1];
    });
    const video = await page.evaluate(async () => {
      const canvas = document.createElement('canvas');
      canvas.width = 960;
      canvas.height = 540;
      const ctx = canvas.getContext('2d')!;
      const stream = canvas.captureStream(12);
      const recorder = new MediaRecorder(stream, { mimeType: 'video/webm;codecs=vp8' });
      const bytes: Blob[] = [];
      const completed = new Promise<Blob>(done => { recorder.onstop = () => done(new Blob(bytes, { type: 'video/webm' })); });
      recorder.ondataavailable = event => bytes.push(event.data);
      recorder.start();
      let frame = 0;
      const draw = window.setInterval(() => {
        ctx.fillStyle = 'white';
        ctx.fillRect(0, 0, canvas.width, canvas.height);
        ctx.fillStyle = 'black';
        ctx.font = '34px sans-serif';
        [
          'USING A RAIN GAUGE', 'A rain gauge measures precipitation.', 'Use millimeters for rainfall depth.',
          'Keep the gauge clear of roofs and trees.', 'Read at the bottom of the water curve.',
          'Record measurements at the same time each day.',
        ].forEach((line, index) => ctx.fillText(line, 40, 65 + index * 65));
        ctx.fillText(String(frame++), 40, 500);
      }, 85);
      await new Promise(done => setTimeout(done, 8000));
      clearInterval(draw);
      recorder.stop();
      stream.getTracks().forEach(track => track.stop());
      return [...new Uint8Array(await (await completed).arrayBuffer())];
    });
    const observationText = 'A measurement log records the date, time, measurement unit and measured value. Use one unit throughout a table unless values are explicitly converted. Use consistent times so recorded observations can be compared. Repeat the measurements to identify patterns and keep abnormal values for later review.';
    await dayGroups[0].getByLabel(/Upload PDFs/).setInputFiles({
      name: 'units.pdf', mimeType: 'application/pdf',
      buffer: await pdf('Length can be measured in meters or centimeters. There are 100 centimeters in one meter. Use the same unit throughout a comparison. A conversion changes the number and unit but keeps the length the same. For example, 2 meters equals 200 centimeters.'),
    });
    await dayGroups[1].getByLabel(/Upload PDFs/).setInputFiles({ name: 'rain-gauge.webm', mimeType: 'video/webm', buffer: Buffer.from(video) });
    await dayGroups[2].getByLabel(/Upload PDFs/).setInputFiles([
      { name: 'observation-log.pdf', mimeType: 'application/pdf', buffer: await pdf(observationText) },
      { name: 'observation-log.png', mimeType: 'image/png', buffer: Buffer.from(image, 'base64') },
    ]);
    await page.getByRole('button', { name: 'Save materials and generate' }).click();
    await expect(page.getByText('Materials saved. Check each day for generation progress.')).toBeVisible({ timeout: 30000 });
    await expect.poll(async () => {
      const jobs = await db.contentProcessingJob.findMany({ where: { courseId }, select: { status: true, errorMessage: true }, orderBy: { createdAt: 'asc' } });
      if (jobs.some(job => job.status === 'FAILED' || job.status === 'AWAITING_TRANSCRIPT')) {
        throw new Error(jobs.map(job => job.status + ' ' + (job.errorMessage ?? '')).join('\n'));
      }
      return jobs.map(job => job.status);
    }, { timeout: 200000, intervals: [1000, 3000] }).toEqual(['READY', 'READY', 'READY']);
    await page.goto('/app/courses/' + course.id);
    await page.getByText('Day-wise AI course setup', { exact: true }).click();
    await expect(page.getByRole('button', { name: 'Preview lesson and assessment' })).toHaveCount(3);
    await page.getByRole('button', { name: 'Preview lesson and assessment' }).first().click();
    await expect(page.getByRole('heading', { name: 'Generated lesson' })).toBeVisible();
    await page.getByRole('button', { name: 'Close preview' }).click();
    await page.getByRole('button', { name: 'Publish day-wise course' }).click();
    await expect(page.getByText('Course and all configured days published.')).toBeVisible();
    const days = await db.lesson.findMany({ where: { module: { courseId } }, orderBy: { day: 'asc' } });
    const quizOptions = await db.quiz.findMany({
      where: { courseId, generationSource: 'AI_DAY', isPublished: true },
      orderBy: { lesson: { day: 'asc' } },
      include: { questions: { orderBy: { position: 'asc' }, include: { options: { orderBy: { position: 'asc' } } } } },
    });
    await page.getByRole('button', { name: 'Sign out' }).click();
    await login(page, 'student', student.email, password);
    await page.goto('/app/lessons/' + days[1].id);
    await expect(page.getByText(/Complete Day 1.*first/)).toBeVisible();
    await page.goto('/app/lessons/' + days[0].id);
    await expect(page.getByText(/1 of 1 required pages viewed/)).toBeVisible({ timeout: 20000 });
    await expect(page.getByRole('button', { name: 'Start Assessment' })).toHaveCount(0);
    await page.getByRole('button', { name: 'Finish Learning' }).click();
    await expect(page.getByRole('button', { name: 'Start Assessment' })).toBeVisible();

    async function answer(day: number, correct: boolean, label: string) {
      await page.getByRole('button', { name: label }).click();
      for (const [index, question] of quizOptions[day].questions.entries()) {
        if (index) await page.getByRole('button', { name: 'Next question' }).click();
        await page.getByRole('radio', { name: question.options.find(option => option.correct === correct)!.text, exact: true }).check();
      }
      await page.getByRole('button', { name: 'Submit quiz' }).click();
      await page.getByRole('button', { name: 'Confirm & submit quiz' }).click();
      await expect(page.getByRole('heading', { name: /Answer review/ })).toBeVisible();
    }
    await answer(0, false, 'Start Assessment');
    await expect(page.getByRole('link', { name: 'Continue to Day 2' })).toHaveCount(0);
    await answer(0, true, 'Retake Assessment');
    await page.getByRole('link', { name: 'Continue to Day 2' }).click();
    const player = page.locator('video');
    await expect(player).toBeVisible({ timeout: 12000 });
    await player.evaluate(async element => { element.muted = true; await element.play(); });
    await expect(page.getByRole('button', { name: 'Finish Learning' })).toBeEnabled({ timeout: 16000 });
    await page.getByRole('button', { name: 'Finish Learning' }).click();
    await answer(1, true, 'Start Assessment');
    await page.getByRole('button', { name: 'Sign out' }).click();
    await login(page, 'student', student.email, password);
    await page.goto('/app/lessons/' + days[2].id);
    await expect(page.getByRole('heading', { name: /Day 3.*Recording observations/ })).toBeVisible();
    await expect(page.getByText('observation-log.png', { exact: true })).toBeVisible();
    await expect(page.getByRole('button', { name: 'Start Assessment' })).toHaveCount(0);
  } finally {
    const users = await db.user.findMany({ where: { email: { startsWith: prefix } }, select: { id: true } });
    await db.auditLog.deleteMany({ where: { actorId: { in: users.map(user => user.id) } } });
    const files = courseId ? await db.teachingFile.findMany({ where: { lesson: { module: { courseId } } }, select: { objectKey: true } }) : [];
    await db.user.deleteMany({ where: { email: { startsWith: prefix } } });
    if (courseId) await db.course.deleteMany({ where: { id: courseId } });
    if (!process.env.TEACHING_S3_BUCKET) {
      for (const file of files) {
        if (/^[a-zA-Z0-9._/-]+$/.test(file.objectKey) && !file.objectKey.includes('..')) {
          await rm(resolve(process.env.TEACHING_FILE_DIR || '.private-materials', file.objectKey), { force: true });
        }
      }
    }
    await db.$disconnect();
  }
});

test('admin uploads course PDFs without lessons and publishes a generated plan from Assessments', async ({ page }) => {
  test.skip(process.env.DAY_LEARNING_LIVE_BROWSER !== '1', 'Requires the configured Gemini API and an isolated test database.');
  test.setTimeout(240_000);
  const db = new PrismaClient({ adapter: new PrismaPg({ connectionString: process.env.DATABASE_URL }) });
  const prefix = 'material-plan-ui-' + randomBytes(6).toString('hex');
  const password = randomBytes(16).toString('hex');
  const passwordHash = await bcrypt.hash(password, 10);
  let courseId = '';
  try {
    const admin = await db.user.create({ data: {
      name: 'Materials Admin', email: prefix + '-admin@example.invalid', passwordHash, roleName: 'ADMIN',
    } });
    const student = await db.user.create({ data: {
      name: 'Materials Student', email: prefix + '-student@example.invalid', passwordHash, roleName: 'STUDENT', student: { create: {} },
    } });
    const course = await db.course.create({ data: {
      title: 'PDF-only Materials Browser Course', slug: prefix, description: 'Synthetic documents for verifying the course upload flow.',
      duration: 2, publicVisible: false, createdById: admin.id,
      dayLearningPolicy: { questionCount: 2, passPercent: 100 }, enrollments: { create: { studentId: student.id } },
    } });
    courseId = course.id;
    await login(page, 'admin', admin.email, password);
    await page.goto('/app/courses/' + course.id);
    await page.getByRole('button', { name: 'Upload PDF / Add Video' }).click();
    async function upload(name: string, text: string) {
      await page.getByLabel('Upload PDF, Image, Slide, Doc, or Video').setInputFiles({ name, mimeType: 'application/pdf', buffer: await pdf(text) });
      await page.getByRole('button', { name: 'Upload file resource' }).click();
      await expect(page.getByText(/Uploaded resource/)).toBeVisible({ timeout: 30000 });
    }
    await upload('length-units.pdf', 'Length is measured in meters or centimeters. One meter equals one hundred centimeters. Convert lengths to a common unit before comparing them. Measurements of the same object should be repeated and checked for consistency.');
    await upload('air-temperature.pdf', 'A thermometer measures air temperature. Place the thermometer in shade to avoid direct heat from the Sun. Wait for the reading to stabilize. Record the time, temperature and unit together in an observation table.');
    await page.goto('/app/assessments');
    await page.getByRole('combobox', { name: 'Course', exact: true }).selectOption(courseId);
    await page.getByRole('combobox', { name: 'Generation Source Type' }).selectOption('FILE');
    await expect(page.getByRole('option', { name: /length-units\.pdf.*application\/pdf/ })).toHaveCount(1);
    await expect(page.getByRole('option', { name: /air-temperature\.pdf.*application\/pdf/ })).toHaveCount(1);
    await page.getByRole('combobox', { name: 'Generation Source Type' }).selectOption('COURSE');
    await page.getByRole('button', { name: 'Generate Both', exact: true }).click();
    await expect.poll(async () => {
      const jobs = await db.contentProcessingJob.findMany({
        where: { courseId, sourceKind: 'DAY_MATERIALS' }, select: { status: true, errorMessage: true }, orderBy: { createdAt: 'asc' },
      });
      if (jobs.some(job => job.status === 'FAILED')) throw new Error(jobs.map(job => job.errorMessage || job.status).join('\n'));
      return jobs.map(job => job.status);
    }, { timeout: 150000, intervals: [1000, 2000] }).toEqual(['READY', 'READY']);
    await expect(page.getByRole('button', { name: 'Preview assessment' })).toHaveCount(2);
    await expect(page.getByText('Generated and validated 2 days.')).toBeVisible();
    await expect(page.getByText('Learning content · Ready for review', { exact: true })).toHaveCount(2);
    await expect(page.getByText('Assessment · Ready for review', { exact: true })).toHaveCount(2);
    await expect(page.getByText('Preview generated learning content', { exact: true })).toHaveCount(2);
    await page.getByText('Preview generated learning content', { exact: true }).first().click();
    await expect(page.getByRole('heading', { level: 5 }).first()).toBeVisible();
    await page.getByRole('button', { name: 'Preview assessment' }).first().click();
    await expect(page.getByRole('heading', { name: 'Generated lesson' })).toBeVisible();
    await page.getByRole('button', { name: 'Close preview' }).click();
    await page.getByRole('button', { name: 'Publish generated course plan' }).click();
    await expect(page.getByText('Generated days and assessments published.')).toBeVisible();
    const days = await db.lesson.findMany({ where: { module: { courseId } }, orderBy: { day: 'asc' } });
    await page.getByRole('button', { name: 'Sign out' }).click();
    await login(page, 'student', student.email, password);
    await page.goto('/app/lessons/' + days[1].id);
    await expect(page.getByText(/Complete Day 1.*first/)).toBeVisible();
    await page.goto('/app/lessons/' + days[0].id);
    await expect(page.getByRole('heading', { name: 'Learning objectives' })).toBeVisible();
    await expect(page.getByText('1 of 1 required pages viewed')).toBeVisible({ timeout: 25000 });
    await page.getByRole('button', { name: 'Finish Learning' }).click();
    await expect(page.getByRole('button', { name: 'Start Assessment' })).toBeVisible();
    const quiz = await db.quiz.findFirstOrThrow({
      where: { lessonId: days[0].id, isPublished: true }, include: { questions: { orderBy: { position: 'asc' }, include: { options: true } } },
    });
    async function submit(correct: boolean) {
      await page.getByRole('button', { name: correct ? 'Retake Assessment' : 'Start Assessment' }).click();
      for (const [index, question] of quiz.questions.entries()) {
        if (index) await page.getByRole('button', { name: 'Next question' }).click();
        await page.getByRole('radio', { name: question.options.find(option => option.correct === correct)!.text, exact: true }).check();
      }
      await page.getByRole('button', { name: 'Submit quiz' }).click();
      await page.getByRole('button', { name: 'Confirm & submit quiz' }).click();
    }
    await submit(false);
    await expect(page.getByRole('button', { name: 'Retake Assessment' })).toBeVisible();
    await page.goto('/app/lessons/' + days[1].id);
    await expect(page.getByText(/Complete Day 1.*first/)).toBeVisible();
    await page.goto('/app/lessons/' + days[0].id);
    await submit(true);
    await expect(page.getByRole('link', { name: 'Continue to Day 2' })).toBeVisible();
    await page.getByRole('button', { name: 'Sign out' }).click();
    await login(page, 'student', student.email, password);
    await page.goto('/app/lessons/' + days[0].id);
    await expect(page.getByRole('heading', { name: 'Day completed' })).toBeVisible();
    await expect(page.getByRole('link', { name: 'Continue to Day 2' })).toBeVisible();
    await page.getByRole('button', { name: 'Sign out' }).click();
    await login(page, 'admin', admin.email, password);
    await page.goto('/app/assessments');
    const assessmentCard = page.getByRole('article')
      .filter({ has: page.getByRole('button', { name: 'Preview questions' }) })
      .filter({ has: page.getByText(quiz.title, { exact: true }) })
      .filter({ hasText: 'Day 1 · ' + days[0].title });
    await expect(assessmentCard.getByText('Published', { exact: true })).toBeVisible();
    await expect(assessmentCard.getByText(/2 student attempt/)).toBeVisible();
    await assessmentCard.getByRole('button', { name: 'Preview questions' }).click();
    await expect(page.getByRole('heading', { name: 'Generated lesson' })).toBeVisible();
  } finally {
    const users = await db.user.findMany({ where: { email: { startsWith: prefix } }, select: { id: true } });
    await db.auditLog.deleteMany({ where: { actorId: { in: users.map(user => user.id) } } });
    const files = courseId ? await db.courseResource.findMany({ where: { courseId }, select: { objectKey: true } }) : [];
    await db.user.deleteMany({ where: { email: { startsWith: prefix } } });
    if (courseId) await db.course.deleteMany({ where: { id: courseId } });
    if (!process.env.TEACHING_S3_BUCKET) {
      for (const { objectKey } of files) {
        if (objectKey && /^[a-zA-Z0-9._/-]+$/.test(objectKey) && !objectKey.includes('..')) {
          await rm(resolve(process.env.TEACHING_FILE_DIR || '.private-materials', objectKey), { force: true });
        }
      }
    }
    await db.$disconnect();
  }
});

test('material generation panel follows failed and retried jobs and gates publishing', async ({ page }) => {
  test.skip(process.env.DAY_LEARNING_LIVE_BROWSER !== '1', 'Requires an isolated browser test database.');
  const db = new PrismaClient({ adapter: new PrismaPg({ connectionString: process.env.DATABASE_URL }) });
  const suffix = randomBytes(6).toString('hex');
  const password = randomBytes(16).toString('hex');
  const admin = await db.user.create({ data: {
    name: 'Evidence Status Admin', email: `evidence-status-${suffix}@example.invalid`,
    passwordHash: await bcrypt.hash(password, 10), roleName: 'ADMIN',
  } });
  const course = await db.course.create({ data: {
    title: 'Source evidence status fixture', slug: 'evidence-status-' + suffix, description: 'Synthetic generation statuses.',
    duration: 1, createdById: admin.id,
  } });
  let jobId = '';
  let status = '';
  const materialPath = '**/studio/courses/' + course.id + '/material-generation';
  await page.route(materialPath, async route => {
    if (route.request().method() === 'POST') {
      jobId = 'first-job';
      status = 'PENDING';
      await route.fulfill({ status: 202, json: [{ jobId }] });
      return;
    }
    await route.fulfill({ json: {
      canPublish: status === 'READY', course: { title: course.title, modules: [] },
      sources: [{ id: 'pdf', name: 'Software Development.pdf', mime: 'application/pdf', published: true }],
      jobs: !jobId ? [] : [{
        id: jobId, lessonId: 'lesson', day: 1, title: 'Source evidence', output: 'BOTH',
        status, progress: status === 'PENDING' ? 5 : 100,
        errorMessage: status === 'FAILED' ? 'Question 2: The evidence quote must appear in the cited source block.' : null,
        sourceProgress: [{ id: 'pdf', name: 'Software Development.pdf', status: 'EXTRACTED' }],
        assessmentId: status === 'READY' ? 'ready-quiz' : null,
      }],
    } });
  });
  await page.route('**/studio/material-generation/jobs/first-job/retry', async route => {
    jobId = 'retry-job';
    status = 'VALIDATING';
    await route.fulfill({ status: 202, json: { id: jobId } });
  });
  try {
    await login(page, 'admin', admin.email, password);
    await page.goto('/app/assessments');
    await page.getByRole('combobox', { name: 'Course', exact: true }).selectOption(course.id);
    await page.getByRole('button', { name: 'Generate Both', exact: true }).click();
    await expect(page.getByText('Generation in progress for 1 day.')).toBeVisible();
    status = 'FAILED';
    await expect(page.getByText(/Generation failed for 1 day/)).toBeVisible();
    await expect(page.getByText('Generation in progress for 1 day.')).toHaveCount(0);
    await expect(page.getByText(/Question 2: The evidence quote/)).toBeVisible();
    await expect(page.getByText('Software Development.pdf · Extracted', { exact: true })).toBeVisible();
    const publish = page.getByRole('button', { name: 'Publish generated course plan' });
    await expect(publish).toBeDisabled();
    await page.getByRole('button', { name: 'Retry processing' }).click();
    await expect(page.getByText('Generation in progress for 1 day.')).toBeVisible();
    status = 'READY';
    await expect(page.getByText('Generated and validated 1 day.')).toBeVisible();
    await expect(page.getByText(/Generation failed for 1 day/)).toHaveCount(0);
    await expect(publish).toBeEnabled();
  } finally {
    await db.auditLog.deleteMany({ where: { actorId: admin.id } });
    await db.course.delete({ where: { id: course.id } });
    await db.user.delete({ where: { id: admin.id } });
    await db.$disconnect();
  }
});
