import { randomBytes } from 'node:crypto';
import 'dotenv/config';
import bcrypt from 'bcryptjs';
import { expect, test } from '@playwright/test';
import { PrismaClient } from '@prisma/client';
import { PrismaPg } from '@prisma/adapter-pg';
import { curriculum } from '../../prisma/lessons/index.js';

async function createAdminCourseFixture(db: PrismaClient, prefix: string, adminId: string, facultyId?: string, publicVisible = false) {
  const day1 = curriculum[0];
  const day2 = curriculum[1];
  const course = await db.course.create({
    data: {
      title: 'Admin AI Program ' + prefix.slice(-4),
      slug: prefix + '-course',
      description: 'Instructor authored training course for automated verification.',
      duration: 14,
      published: true,
      publicVisible,
      isSystemSeed: false,
      strictDays: false,
      releaseMode: 'OPEN',
      createdById: adminId,
      ...(facultyId ? { faculty: { create: { facultyId } } } : {}),
      modules: {
        create: [
          {
            title: 'AI Foundations',
            position: 1,
            lessons: {
              create: [
                {
                  day: 1,
                  title: day1.title,
                  visible: true,
                  content: day1.content,
                  assignments: {
                    create: {
                      title: 'Day 1 · ' + day1.title,
                      instructions: day1.content.assignment,
                      instructionsTe: day1.content.assignmentTe,
                    },
                  },
                  quizzes: {
                    create: {
                      title: 'Day 1 · ' + day1.title + ' quiz',
                      revision: 1,
                      required: true,
                      durationSeconds: 420,
                      questions: {
                        create: day1.quiz.map((q, i) => ({
                          revision: 1,
                          position: i + 1,
                          text: q.text,
                          explanation: q.explanation,
                          difficulty: q.difficulty,
                          options: {
                            create: q.options.map((opt, idx) => ({
                              position: idx + 1,
                              text: opt,
                              correct: idx === q.correct,
                            })),
                          },
                        })),
                      },
                    },
                  },
                },
                {
                  day: 2,
                  title: day2.title,
                  visible: true,
                  content: day2.content,
                },
              ],
            },
          },
        ],
      },
    },
    include: { modules: { include: { lessons: true } } },
  });
  return course;
}

test('the mobile catalog and registration navigation fit the screen without default courses', async ({ page }) => {
  await page.setViewportSize({ width: 375, height: 812 });
  const sessionCheck = page.waitForResponse(response => response.url().endsWith('/api/auth/refresh?restore=1'));
  await page.goto('/');
  expect((await sessionCheck).status()).toBe(204);
  await expect(page.getByRole('heading', { name: /build your future with/i })).toBeVisible();
  await expect(page.getByText('Complete AI Training Program')).toHaveCount(0);

  await page.getByRole('button', { name: 'Open navigation' }).click();
  await page.getByRole('link', { name: 'Curriculum', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'Courses & curriculum' })).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(375);

  // Verify empty catalog message when no published courses exist
  await page.route('**/api/courses', route => route.fulfill({ status: 200, contentType: 'application/json', body: '[]' }));
  await page.reload();
  await expect(page.getByText('No courses available yet. New training programs will be announced soon.')).toBeVisible();
  await page.unroute('**/api/courses');

  await page.getByRole('link', { name: 'Get Started' }).click();
  await expect(page.getByRole('heading', { name: 'Create your student account' })).toBeVisible();
});

test('a student registers without auto-enrollment, sees empty state, then studies an enrolled course in Telugu', async ({ page }) => {
  const prefix = 'browser-' + randomBytes(8).toString('hex');
  const email = prefix + '@example.invalid';
  const adminEmail = prefix + '-admin@example.invalid';
  const password = 'abcdefgh';
  const db = new PrismaClient({ adapter: new PrismaPg({ connectionString: process.env.DATABASE_URL }) });
  let createdCourseId = '';

  try {
    await page.goto('/register');
    await page.getByRole('button', { name: 'Create account' }).click();
    await expect(page).toHaveURL(/\/register$/);
    await page.getByLabel('Full name').fill('Browser Learner');
    await page.getByLabel('Email address').fill(email);
    await page.getByLabel('Password', { exact: true }).fill(password);
    await page.getByRole('button', { name: 'Show password' }).click();
    await expect(page.getByLabel('Password', { exact: true })).toHaveAttribute('type', 'text');
    await page.getByRole('button', { name: 'Hide password' }).click();
    await expect(page.getByLabel('Password', { exact: true })).toHaveAttribute('type', 'password');
    await page.getByRole('button', { name: 'Create account' }).click();

    // Newly registered student starts with 0 enrollments and sees no default courses
    await expect(page.getByRole('heading', { name: 'Welcome, Browser' })).toBeVisible({ timeout: 15000 });
    await expect(page.getByRole('heading', { name: 'You are not enrolled in any course yet.' })).toBeVisible();
    await expect(page.getByRole('link', { name: 'View published courses' }).first()).toBeVisible();
    await page.reload();
    await expect(page.getByRole('heading', { name: 'You are not enrolled in any course yet.' })).toBeVisible();

    // Admin creates & publishes an instructor course and enrolls the student
    const passwordHash = await bcrypt.hash(password, 12);
    const adminUser = await db.user.create({ data: { name: 'Course Creator', email: adminEmail, passwordHash, roleName: 'ADMIN' } });
    const studentUser = await db.user.findUniqueOrThrow({ where: { email } });
    const course = await createAdminCourseFixture(db, prefix, adminUser.id);
    createdCourseId = course.id;
    await db.enrollment.create({ data: { courseId: course.id, studentId: studentUser.id } });

    await page.setViewportSize({ width: 390, height: 844 });
    await page.reload();
    await expect(page.getByRole('heading', { name: 'Upcoming activities' })).toBeVisible();
    await expect(page.getByRole('link', { name: /^Day 1 · Introduction to Artificial Intelligence Day 1$/ })).toBeVisible();
    await expect(page.getByRole('button', { name: 'Ask AI Tutor' })).toHaveCount(1);
    await page.getByRole('link', { name: 'Continue learning' }).click();
    await expect(page.getByRole('heading', { name: 'Introduction to Artificial Intelligence' })).toBeVisible();
    await page.getByRole('button', { name: 'తెలుగు' }).click();
    await expect(page.locator('[lang="te"]')).toContainText('కృత్రిమ మేధస్సు');
    await page.getByRole('button', { name: 'Projector mode', exact: true }).click();
    await expect(page.getByRole('button', { name: 'Exit projector mode' })).toBeVisible();
    await page.keyboard.press('ArrowRight');
    await expect(page.getByRole('heading', { name: 'ప్రాయోగిక ప్రదర్శన' })).toBeVisible();
    await expect(page.getByRole('heading', { name: 'ఆశించిన ఫలితం' })).toBeVisible();
    await expect(page.getByText(/టమాటా ఆకు చిత్రం/).first()).toBeVisible();
    await page.getByRole('button', { name: 'Exit projector mode' }).click();
    await page.getByRole('button', { name: 'Mark as completed' }).click();
    await expect(page.getByRole('region', { name: 'Lesson completion' })).toBeVisible();
    await page.getByRole('button', { name: 'Next lesson' }).click();
    await expect(page.getByRole('heading', { name: 'History and Evolution of AI' })).toBeVisible();
    await page.getByRole('button', { name: 'Open navigation', exact: true }).click();
    await page.getByRole('link', { name: 'Learning history' }).click();
    await expect(page.getByRole('link', { name: /^Day 1 · Introduction to Artificial Intelligence/i })).toBeVisible();

    const day1 = course.modules[0].lessons.find(lesson => lesson.day === 1)!;
    const day2 = course.modules[0].lessons.find(lesson => lesson.day === 2)!;
    const firstVisit = { studentId: studentUser.id, lessonId: day1.id };
    const secondVisit = { studentId: studentUser.id, lessonId: day2.id };
    const now = Date.now();
    await db.learningWorkspace.update({
      where: { studentId_lessonId: firstVisit },
      data: { visitedAt: new Date(now), lastSection: 'theory' },
    });
    await db.learningWorkspace.upsert({
      where: { studentId_lessonId: secondVisit },
      create: { ...secondVisit, visitedAt: new Date(now - 60_000), lastSection: 'practice' },
      update: { visitedAt: new Date(now - 60_000), lastSection: 'practice' },
    });

    await page.goto('/app');
    const resume = page.getByRole('link', { name: 'Continue learning' });
    await expect(resume).toHaveAttribute('href', '/app/lessons/' + day2.id + '?section=practice');
    await expect(page.getByRole('progressbar', { name: 'Overall lesson completion' })).toHaveAttribute('value', '1');

    const prerequisite = await db.lessonPrerequisite.create({
      data: { lessonId: day2.id, prerequisiteLessonId: day1.id, minQuizScore: 70 },
    });
    await page.reload();
    await expect(page.getByRole('heading', { name: 'Your next lessons are locked' })).toBeVisible();
    await expect(resume).toHaveCount(0);

    await db.lessonPrerequisite.delete({ where: { id: prerequisite.id } });
    await db.lessonProgress.create({ data: secondVisit });
    await page.reload();
    await expect(page.getByRole('heading', { name: 'All lessons completed' })).toBeVisible();
    await expect(page.getByRole('progressbar', { name: 'Overall lesson completion' })).toHaveAttribute('value', '2');
    await expect(resume).toHaveCount(0);

    await page.setViewportSize({ width: 1280, height: 800 });
    await page.getByRole('button', { name: 'Sign out' }).click();
    await expect(page.getByRole('heading', { name: /build your future with/i })).toBeVisible();
  } finally {
    const users = await db.user.findMany({ where: { email: { startsWith: prefix } }, select: { id: true } });
    await db.auditLog.deleteMany({ where: { actorId: { in: users.map(u => u.id) } } });
    await db.user.deleteMany({ where: { email: { startsWith: prefix } } });
    if (createdCourseId) await db.course.deleteMany({ where: { id: createdCourseId } });
    await db.$disconnect();
  }
});

test('administrators and faculty reach their scoped portal pages', async ({ page }) => {
  const renderingErrors: string[] = [];
  page.on('pageerror', error => renderingErrors.push(error.message));
  page.on('console', message => {
    if (/createRoot|removeChild/.test(message.text())) renderingErrors.push(message.text());
  });
  const prefix = 'browser-' + randomBytes(10).toString('hex');
  const password = randomBytes(18).toString('hex');
  const passwordHash = await bcrypt.hash(password, 12);
  const db = new PrismaClient({ adapter: new PrismaPg({ connectionString: process.env.DATABASE_URL }) });
  let createdCourseId = '';

  try {
    const adminEmail = prefix + '-admin@example.invalid';
    const facultyEmail = prefix + '-faculty@example.invalid';
    const adminUser = await db.user.create({ data: { name: 'Browser Admin', email: adminEmail, passwordHash, roleName: 'ADMIN' } });
    const facultyUser = await db.user.create({ data: { name: 'Browser Faculty', email: facultyEmail, passwordHash, roleName: 'FACULTY', faculty: { create: {} } } });
    const course = await createAdminCourseFixture(db, prefix, adminUser.id, facultyUser.id);
    createdCourseId = course.id;
    const day1 = course.modules[0].lessons.find(l => l.day === 1)!;

    for (const number of ['One', 'Two']) {
      await db.user.create({
        data: { name: 'Browser Enrollment ' + number, email: prefix + '-' + number.toLowerCase() + '@example.invalid', passwordHash, roleName: 'STUDENT', student: { create: {} } },
      });
    }

    await page.goto('/login/admin');
    await page.getByLabel('Email address').fill(adminEmail);
    await page.getByLabel('Password', { exact: true }).fill(password);
    await page.getByRole('button', { name: 'Sign in' }).click();
    await expect(page.getByRole('heading', { name: 'Platform overview' })).toBeVisible();
    // Re-evaluating the Vite entry must reuse its root during development updates.
    await page.evaluate(async () => {
      for (const version of [1, 2]) {
        await import('/web/bootstrap.tsx?root-regression=' + version);
      }
    });
    await expect(page.getByRole('heading', { name: 'Platform overview' })).toBeVisible();
    await page.reload();
    await expect(page.getByRole('heading', { name: 'Platform overview' })).toBeVisible();
    expect(renderingErrors).toEqual([]);
    await page.route('**/api/learning/courses', route => route.fulfill({ status: 200, contentType: 'application/json', body: '[]' }));
    await page.goto('/app/quizzes');
    await expect(page.getByText('No lessons are available yet.')).toBeVisible();
    await expect(page.getByRole('link', { name: 'Create a lesson in Courses & lessons' })).toBeVisible();
    await expect(page.getByText('Create assessment', { exact: true })).toHaveCount(0);
    await page.unroute('**/api/learning/courses');
    await db.lesson.update({ where: { id: day1.id }, data: { visible: false } });
    await page.reload();
    await page.getByText('Create assessment', { exact: true }).click();
    await page.getByRole('combobox', { name: 'Lesson', exact: true }).selectOption(day1.id);
    await expect(page.getByRole('combobox', { name: 'Lesson', exact: true })).toHaveValue(day1.id);
    await db.lesson.update({ where: { id: day1.id }, data: { visible: true } });
    await page.getByRole('link', { name: 'Courses & lessons' }).click();

    // Seeded demo course never appears in Admin course builder; creator info is shown on admin course
    await expect(page.getByText('Complete AI Training Program')).toHaveCount(0);
    await expect(page.getByText(/Created by Browser Admin/).first()).toBeVisible();

    await page.getByText('Curriculum quality report', { exact: true }).click();
    await expect(page.getByText(/lessons meet content checks/).first()).toBeVisible();

    const targetCard = page.locator('article').filter({ hasText: course.title });
    await targetCard.getByText('Week 1 · AI Foundations', { exact: true }).click();
    await targetCard.getByRole('button', { name: 'Edit lesson', exact: true }).first().click();
    await expect(targetCard.getByLabel('Theory, separate paragraphs with blank lines (English)')).toHaveValue(/Narrow|narrow/);
    const lessonEditor = targetCard.getByText('Edit day 1', { exact: true }).locator('..');
    await lessonEditor.getByRole('button', { name: 'Save changes' }).click();
    await expect(lessonEditor.getByText('Saved.', { exact: true })).toBeVisible();
    await targetCard.getByText('Lesson assignments and quiz questions', { exact: true }).click();
    await targetCard.getByText(/Day 1 · Introduction to Artificial Intelligence quiz · /).click();
    await expect(targetCard.getByLabel('Correct option').first()).toBeVisible();

    await page.getByRole('link', { name: 'Users & faculty' }).click();
    await expect(page.getByText('Create faculty account', { exact: true })).toBeVisible();
    await page.getByText('Create admin account', { exact: true }).click();
    const adminForm = page.locator('details').filter({ hasText: 'Create admin account' });
    await adminForm.getByRole('button', { name: 'Show password' }).click();
    await expect(adminForm.getByLabel('Initial password')).toHaveAttribute('type', 'text');

    await page.getByRole('link', { name: 'Students & reports' }).click();
    await page.getByRole('combobox', { name: 'Course' }).selectOption(course.id);
    await expect(page.getByText('1 modules · 2 lessons · 1 assignments · 1 quizzes per student')).toBeVisible();
    await page.getByLabel('Assigned faculty').selectOption({ label: 'Browser Faculty' });
    await page.getByLabel(/Browser Enrollment One/).check();
    await page.getByLabel(/Browser Enrollment Two/).check();
    await page.getByRole('button', { name: 'Assign Full Course' }).click();
    await expect(page.getByText('Course assigned.', { exact: true })).toBeVisible();
    await page.getByRole('button', { name: 'Sign out' }).click();
    await expect(page.getByRole('heading', { name: /build your future with/i })).toBeVisible();

    await page.goto('/login/faculty');
    await page.getByLabel('Email address').fill(facultyEmail);
    await page.getByLabel('Password', { exact: true }).fill(password);
    await page.getByRole('button', { name: 'Sign in' }).click();
    await expect(page.getByRole('heading', { name: 'Faculty overview' })).toBeVisible();
    await expect(page.getByRole('link', { name: 'Users & faculty' })).toHaveCount(0);
    await page.getByRole('link', { name: 'Attendance', exact: true }).click();
    await page.getByRole('combobox', { name: 'Lesson', exact: true }).selectOption(day1.id);
    await expect(page.getByLabel('Attendance for Browser Enrollment One')).toBeVisible();
    await expect(page.getByLabel('Attendance for Browser Enrollment Two')).toBeVisible();
  } finally {
    const users = await db.user.findMany({ where: { email: { startsWith: prefix } }, select: { id: true } });
    await db.auditLog.deleteMany({ where: { actorId: { in: users.map(user => user.id) } } });
    await db.user.deleteMany({ where: { email: { startsWith: prefix } } });
    if (createdCourseId) await db.course.deleteMany({ where: { id: createdCourseId } });
    await db.$disconnect();
  }
});

test('studio end-to-end: admin draft workflow, filter tabs, PDF upload & viewer, video confirmation, sequential unlock, archiving, and AI Tutor', async ({ page }) => {
  test.setTimeout(90000);
  const prefix = 'studio-e2e-' + randomBytes(6).toString('hex');
  const password = randomBytes(18).toString('hex');
  const passwordHash = await bcrypt.hash(password, 12);
  const db = new PrismaClient({ adapter: new PrismaPg({ connectionString: process.env.DATABASE_URL }) });
  const slug = prefix + '-course';
  let createdCourseId = '';
  let secondTutorCourseId = '';

  const PDFDocument = (await import('pdfkit')).default;
  const pdfBuffer: Buffer = await new Promise((resolve, reject) => {
    const doc = new PDFDocument();
    const chunks: Buffer[] = [];
    doc.on('data', (c: Buffer) => chunks.push(c));
    doc.on('end', () => resolve(Buffer.concat(chunks)));
    doc.on('error', reject);
    doc.fontSize(14).text('Gradient Descent optimizes neural network weights step by step.');
    doc.end();
  });

  try {
    const failedApiCalls: string[] = [];
    page.on('response', resp => {
      if (resp.url().includes('/api/') && resp.status() >= 400 && !resp.url().includes('/staff/courses/')) {
        failedApiCalls.push(`${resp.status()} ${resp.url()}`);
      }
    });

    const adminEmail = prefix + '-admin@example.invalid';
    const studentEmail = prefix + '-student@example.invalid';
    await db.user.create({ data: { name: 'E2E Studio Admin', email: adminEmail, passwordHash, roleName: 'ADMIN' } });
    const student = await db.user.create({ data: { name: 'E2E Studio Student', email: studentEmail, passwordHash, roleName: 'STUDENT', student: { create: {} } } });

    await page.goto('/login/admin');
    await page.getByLabel('Email address').fill(adminEmail);
    await page.getByLabel('Password', { exact: true }).fill(password);
    await page.getByRole('button', { name: 'Sign in' }).click();
    await expect(page.getByRole('heading', { name: 'Platform overview' })).toBeVisible();

    await page.getByRole('link', { name: 'Courses & lessons' }).click();
    await expect(page.getByText('Content Management Analytics & Bulk Publishing')).toBeVisible();
    await expect(page.getByText('Endpoint unavailable')).toHaveCount(0);
    await expect(page.getByText('Total resources')).toBeVisible();

    const pngBytes = Buffer.from(
      'iVBORw0KGgoAAAANSUhEUgAAAAIAAAACCAIAAAD91JpzAAAADklEQVQI12NgYGBgYAAABQABDQottAAAAABJRU5ErkJggg==',
      'base64',
    );

    // New admin course defaults to Draft and uploads a persisted PNG thumbnail
    await page.getByText('Create new course', { exact: true }).click();
    const createCourseBox = page.locator('details').filter({ hasText: 'Create new course' });
    await expect(createCourseBox.getByLabel(/Upload thumbnail image/)).toBeVisible();
    await expect(createCourseBox.getByLabel(/Upload PDF, Slides, Image/)).toBeVisible();
    const courseTitle = 'Studio E2E Course ' + slug;
    await createCourseBox.getByLabel('Course title').fill(courseTitle);
    await createCourseBox.getByLabel('URL slug').fill(slug);
    await createCourseBox.getByLabel('Category').fill('Deep Learning');
    await createCourseBox.getByLabel('Description').fill('End-to-end course builder verification.');
    await createCourseBox.getByLabel(/Upload thumbnail image/).setInputFiles({
      name: 'studio-cover.png',
      mimeType: 'image/png',
      buffer: pngBytes,
    });
    await expect(createCourseBox.getByAltText('Selected course cover preview')).toBeVisible();
    await createCourseBox.getByRole('button', { name: 'Save changes' }).click();
    await expect(createCourseBox.getByText('Saved.', { exact: true })).toBeVisible();

    // Reload admin page and confirm thumbnail persists cleanly
    await page.reload();
    const createdCourse = await db.course.findUniqueOrThrow({ where: { slug } });
    createdCourseId = createdCourse.id;
    expect(createdCourse.published).toBe(false);
    expect(createdCourse.thumbnail).toMatch(new RegExp('^/api/studio/courses/' + createdCourse.id + '/thumbnail\\?v='));

    const courseCard = page.locator('article.card').filter({ has: page.getByRole('heading', { name: courseTitle, exact: true }) });
    await expect(courseCard.getByText('Created by E2E Studio Admin')).toBeVisible();
    await courseCard.locator('.admin-course-cover img').scrollIntoViewIfNeeded();
    await expect(courseCard.locator('.admin-course-cover img')).toBeVisible();
    await expect.poll(async () => courseCard.locator('.admin-course-cover img').evaluate(
      img => (img as HTMLImageElement).complete && (img as HTMLImageElement).naturalWidth > 0,
    )).toBe(true);

    // Submit for review -> verify In review filter tab -> Return to draft
    await courseCard.getByRole('button', { name: 'Submit for review' }).click();
    await expect(courseCard.locator('.tag').filter({ hasText: 'In review' })).toBeVisible();
    await page.getByRole('tab', { name: /^In review \(/ }).click();
    await expect(courseCard).toBeVisible();
    await courseCard.getByRole('button', { name: 'Return to draft' }).click();
    await page.getByRole('tab', { name: /^Draft \(/ }).click();
    await expect(courseCard).toBeVisible();

    // Cannot publish empty draft before content is added
    await courseCard.getByRole('button', { name: 'Publish course' }).click();
    await expect(courseCard.getByText(/Add and publish at least one lesson or course resource/)).toBeVisible();

    // Public API must NOT expose Draft/Review course yet
    const draftCatalog = await (await page.request.get('/api/courses')).json() as { id: string }[];
    expect(draftCatalog.some(c => c.id === createdCourse.id)).toBe(false);
    await page.getByRole('tab', { name: /^All \(/ }).click();

    await courseCard.getByText(/Course & Lesson Resource Manager/).click();
    const resPanel = courseCard.locator('details').filter({ hasText: 'Course & Lesson Resource Manager' });
    await resPanel.locator('input[type="file"]').first().setInputFiles({
      name: 'course-syllabus.pdf',
      mimeType: 'application/pdf',
      buffer: pdfBuffer,
    });
    await resPanel.getByRole('button', { name: 'Upload file resource' }).click();
    await expect(resPanel.getByText('Uploaded resource.')).toBeVisible();
    await resPanel.getByLabel('Resource title').fill('Course Intro YouTube');
    await resPanel.getByLabel(/YouTube \/ HTTPS Video/).fill('https://www.youtube.com/watch?v=dQw4w9WgXcQ');
    await resPanel.getByRole('button', { name: 'Add YouTube / URL resource' }).click();
    await expect(resPanel.getByText('Added link resource.')).toBeVisible();

    await courseCard.getByText('Add weekly module', { exact: true }).click();
    await courseCard.getByLabel('Week title').fill('Module 1 Foundations');
    await courseCard.getByRole('button', { name: 'Add module' }).click();
    await expect(courseCard.getByText('Week 1 · Module 1 Foundations')).toBeVisible();

    await courseCard.getByText('Week 1 · Module 1 Foundations').click();
    await courseCard.getByRole('button', { name: 'Add studio lesson' }).click();
    await courseCard.getByLabel('Lesson title').fill('Day One Studio Lesson');
    await courseCard.getByRole('button', { name: 'Create & open studio' }).click();
    await expect(page.getByRole('heading', { name: /Day 1 · Day One Studio Lesson/ })).toBeVisible();

    // Upload a real PDF and verify upload
    const uploadPanel = page.locator('.upload-panel');
    await uploadPanel.locator('input[type="file"]').setInputFiles({
      name: 'gradient-notes.pdf',
      mimeType: 'application/pdf',
      buffer: pdfBuffer,
    });
    await uploadPanel.getByRole('button', { name: 'Upload resource' }).click();
    await expect(page.getByText('Uploaded "gradient-notes".')).toBeVisible();
    await expect(page.getByText(/gradient-notes\.pdf.*Published/)).toBeVisible();

    // Add English theory, Video lecture, PDF notes sections
    await page.locator('.studio-add-sec select').selectOption('English theory');
    await page.getByRole('button', { name: 'Add section' }).click();
    await page.getByLabel('English content').fill('Gradient descent updates parameters using learning rate alpha.');
    await page.getByLabel('Telugu content (తెలుగు)').fill('గ్రేడియంట్ డిసెంట్ పరామితులను నవీకరిస్తుంది.');

    await page.locator('.studio-add-sec select').selectOption('Video lecture');
    await page.getByRole('button', { name: 'Add section' }).click();
    await page.getByLabel(/YouTube video/).fill('https://www.youtube.com/watch?v=dQw4w9WgXcQ');

    await page.locator('.studio-add-sec select').selectOption('PDF notes');
    await page.getByRole('button', { name: 'Add section' }).click();
    await page.getByRole('button', { name: 'Attach to section' }).first().click();

    await page.getByRole('button', { name: 'Save draft' }).click();
    await expect(page.getByText('Saved draft version.')).toBeVisible();

    // Preview student view modal
    await page.getByRole('button', { name: 'Preview student view' }).click();
    await expect(page.getByRole('dialog', { name: 'Student view preview' })).toBeVisible();
    await page.getByRole('button', { name: 'Close preview' }).click();

    // Publish workflow: Submit for review -> Approve -> Publish
    await page.getByRole('button', { name: 'Submit for review' }).click();
    await expect(page.getByText('Workflow state updated to REVIEW.')).toBeVisible();
    await page.getByRole('button', { name: 'Approve' }).click();
    await expect(page.getByText('Workflow state updated to APPROVED.')).toBeVisible();
    await page.getByRole('button', { name: 'Publish', exact: true }).click();
    await expect(page.getByText('Workflow state updated to PUBLISHED.')).toBeVisible();

    // Create and publish Day 2 directly in the same module
    await page.getByRole('button', { name: '← Back to Course Builder' }).click();
    const week1 = page.locator('article').filter({ hasText: courseTitle }).locator('details').filter({ hasText: 'Week 1 · Module 1 Foundations' });
    await expect(week1).toBeVisible();
    if ((await week1.getAttribute('open')) === null) {
      await week1.getByText('Week 1 · Module 1 Foundations').click();
    }
    await week1.getByRole('button', { name: 'Add studio lesson' }).click();
    await week1.getByLabel('Lesson title').fill('Day Two Unlocked Lesson');
    await week1.getByLabel('Day number').fill('2');
    await week1.getByRole('button', { name: 'Create & open studio' }).click();
    await page.locator('.studio-add-sec select').selectOption('Introduction');
    await page.getByRole('button', { name: 'Add section' }).click();
    await page.getByLabel('English content').fill('Welcome to Day Two!');
    await page.getByRole('button', { name: 'Save draft' }).click();
    await page.getByRole('button', { name: 'Submit for review' }).click();
    await page.getByRole('button', { name: 'Approve' }).click();
    await page.getByRole('button', { name: 'Publish', exact: true }).click();
    await expect(page.getByText('Workflow state updated to PUBLISHED.')).toBeVisible();

    await page.getByRole('button', { name: '← Back to Course Builder' }).click();
    const publishCourseCard = page.locator('article.card').filter({ has: page.getByRole('heading', { name: courseTitle, exact: true }) });
    await publishCourseCard.getByRole('button', { name: 'Publish course' }).click();
    await expect(publishCourseCard.getByRole('button', { name: 'Unpublish course' })).toBeVisible();

    // Published admin course + thumbnail are now visible on public /api/courses and /curriculum
    const liveCatalog = await (await page.request.get('/api/courses')).json() as { id: string; thumbnail: string }[];
    const liveCourse = liveCatalog.find(c => c.id === createdCourse.id);
    expect(liveCourse).toBeDefined();
    expect(liveCourse!.thumbnail).toMatch(new RegExp('^/api/studio/courses/' + createdCourse.id + '/thumbnail'));

    await page.getByRole('button', { name: 'Sign out' }).click();

    await page.goto('/curriculum');
    const pubCard = page.locator('#course-' + createdCourse.id);
    await expect(pubCard).toBeVisible();
    await pubCard.getByAltText(courseTitle + ' course cover').scrollIntoViewIfNeeded();
    await expect(pubCard.getByAltText(courseTitle + ' course cover')).toBeVisible();
    await expect.poll(async () => pubCard.getByAltText(courseTitle + ' course cover').evaluate(
      img => (img as HTMLImageElement).complete && (img as HTMLImageElement).naturalWidth > 0,
    )).toBe(true);

    // Verify responsive widths on public catalog (360, 390, 768, 1440)
    for (const width of [360, 390, 768, 1440]) {
      await page.setViewportSize({ width, height: 900 });
      await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
    }
    await page.setViewportSize({ width: 1280, height: 900 });

    await pubCard.getByRole('link', { name: courseTitle, exact: true }).click();
    await expect(page).toHaveURL(new RegExp('/courses/' + slug + '$'));
    await expect(page.getByRole('heading', { name: courseTitle, exact: true })).toBeVisible();
    await expect(page.locator('link[rel="canonical"]')).toHaveAttribute('href', 'https://one-ai-training-center.vercel.app/courses/' + slug);

    // Student signs in -> sees newly published course in Available courses -> clicks Enroll now -> sees enrolled course & thumbnail!
    await page.goto('/login/student');
    await page.getByLabel('Email address').fill(studentEmail);
    await page.getByLabel('Password', { exact: true }).fill(password);
    await page.getByRole('button', { name: 'Sign in' }).click();
    await expect(page.getByRole('heading', { name: 'Welcome, E2E' })).toBeVisible();
    const availCard = page.locator('section[aria-label="Available courses"] article').filter({ hasText: courseTitle });
    await expect(availCard).toBeVisible();
    await expect(availCard.getByAltText(courseTitle + ' course cover')).toBeVisible();
    await availCard.getByRole('button', { name: 'Enroll now' }).click();
    await expect(page.locator('article').filter({ hasText: courseTitle }).getByRole('link', { name: 'Open course' })).toBeVisible({ timeout: 10000 });
    await page.getByAltText(courseTitle + ' course cover').first().scrollIntoViewIfNeeded();
    await expect.poll(async () => page.getByAltText(courseTitle + ' course cover').first().evaluate(
      img => (img as HTMLImageElement).complete && (img as HTMLImageElement).naturalWidth > 0,
    )).toBe(true);
    await page.reload();
    await expect(page.locator('article').filter({ hasText: courseTitle }).getByRole('link', { name: 'Open course' })).toBeVisible();
    await page.getByRole('link', { name: 'My courses' }).click();
    await expect(page.locator('article').filter({ hasText: courseTitle }).getByRole('link', { name: 'Continue learning' })).toBeVisible();
    for (const width of [360, 390, 768, 1440]) {
      await page.setViewportSize({ width, height: 900 });
      await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
    }
    await page.setViewportSize({ width: 1280, height: 900 });

    // Course uploads have no external URL. Students still need preview and download.
    const coursePdf = await db.courseResource.findFirstOrThrow({ where: { courseId: createdCourse.id, fileName: 'course-syllabus.pdf' } });
    await page.goto('/app/courses/' + createdCourse.id);
    const resourceCard = page.getByRole('article', { name: coursePdf.title, exact: true });
    await resourceCard.getByRole('button', { name: 'Preview', exact: true }).click();
    await expect(resourceCard.getByText('Page 1 of 1')).toBeVisible({ timeout: 15000 });
    await expect(resourceCard.getByLabel('PDF page 1')).toBeVisible();
    const downloadedPdf = page.waitForEvent('download');
    await resourceCard.getByRole('button', { name: 'Download', exact: true }).first().click();
    expect((await downloadedPdf).suggestedFilename()).toBe('course-syllabus.pdf');
    await resourceCard.getByRole('button', { name: 'Finish PDF' }).click();
    await expect(resourceCard.getByText('Finished', { exact: true })).toBeVisible();
    const videoResource = page.getByRole('article', { name: 'Course Intro YouTube', exact: true });
    await videoResource.getByRole('button', { name: 'Preview', exact: true }).click();
    await expect(videoResource.locator('iframe')).toHaveAttribute('src', /youtube/);
    await page.goto('/app');

    await page.getByRole('link', { name: 'D1' }).click();
    await expect(page.getByRole('heading', { name: 'Day One Studio Lesson' })).toBeVisible();
    await expect(page.getByRole('button', { name: 'Next lesson' })).toBeDisabled();

    await page.getByRole('button', { name: 'Mark section completed & continue' }).click();
    await page.getByLabel('I confirm I watched this video lecture and understood the key points.').check();
    await page.getByRole('button', { name: 'Confirm video completed' }).click();
    await expect(page.getByText('Video lecture watched and confirmed complete.')).toBeVisible();

    await page.getByRole('button', { name: /3\. PDF notes/ }).click();
    await expect(page.getByText('Page 1 of 1')).toBeVisible({ timeout: 15000 });
    await expect.poll(() => db.lessonReading.count({ where: { studentId: student.id, openedAt: { not: null }, confirmedAt: null } })).toBe(1);
    await expect(page.getByRole('button', { name: 'Next lesson' })).toBeDisabled();
    expect(await db.lessonProgress.count({ where: { studentId: student.id } })).toBe(0);
    for (const width of [768, 360]) {
      await page.setViewportSize({ width, height: 900 });
      await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
      await expect.poll(() => page.locator('.pdf-canvas-area').evaluate(element => element.scrollWidth - element.clientWidth)).toBeLessThanOrEqual(1);
    }
    await page.setViewportSize({ width: 1280, height: 900 });
    await page.getByRole('button', { name: 'Mark as Read & Finish Lesson' }).click();
    const confirmation = page.getByRole('dialog', { name: 'Confirm your reading' });
    await expect(confirmation).toBeVisible();
    await confirmation.getByRole('button', { name: 'Confirm reading' }).click();
    await expect(page.getByText('Reading confirmed. Lesson completed.')).toBeVisible();
    await page.reload();
    await expect(page.getByRole('region', { name: 'Lesson completion' }).locator('time')).toBeVisible();
    expect(await db.lessonReading.count({ where: { studentId: student.id, confirmedAt: { not: null } } })).toBe(1);

    await expect(page.getByRole('button', { name: 'Next lesson' })).toBeEnabled({ timeout: 10000 });

    await page.getByRole('button', { name: 'AI Tutor' }).click();
    await expect(page.getByText(courseTitle + ' · Week 1 · Day 1')).toBeVisible();
    await page.getByRole('textbox', { name: 'Tutor question' }).fill('What does this lesson say gradient descent updates?');
    await page.getByRole('button', { name: 'Send' }).click();
    await expect(page.locator('.tutor-msg-assistant').last()).toContainText(/Day One Studio Lesson|Gradient descent|gradient/i);

    await page.getByRole('button', { name: 'Next lesson' }).click();
    await expect(page.getByRole('heading', { name: 'Day Two Unlocked Lesson' })).toBeVisible();

    const studioWeek = await db.courseModule.findFirstOrThrow({ where: { courseId: createdCourseId, position: 1 } });
    const firstStudioLesson = await db.lesson.findFirstOrThrow({ where: { moduleId: studioWeek.id, day: 1 } });
    const alternateCourse = await db.course.create({ data: {
      title: 'Second tutor course with a deliberately long title to check wrapping and selector width on small screens',
      slug: prefix + '-tutor-context', description: 'Separate course context', duration: 1, published: true,
      createdById: createdCourse.createdById, enrollments: { create: { studentId: student.id } },
    } });
    secondTutorCourseId = alternateCourse.id;
    await page.goto('/app/tutor');
    const tutor = page.getByRole('complementary', { name: 'AI Tutor' });
    const courseSelect = tutor.getByRole('combobox', { name: 'Course', exact: true });
    const weekSelect = tutor.getByRole('combobox', { name: 'Week (optional)' });
    const lessonSelect = tutor.getByRole('combobox', { name: 'Day & Lesson (optional)' });
    await courseSelect.selectOption(createdCourseId, { timeout: 10000 });
    await weekSelect.selectOption(studioWeek.id, { timeout: 10000 });
    await lessonSelect.selectOption(firstStudioLesson.id, { timeout: 10000 });
    for (const language of ['en', 'te']) {
      await tutor.getByRole('combobox', { name: 'Tutor language' }).selectOption(language);
      await tutor.getByRole('textbox', { name: 'Tutor question' }).fill('Explain gradient descent');
      const sent = page.waitForRequest(request => request.url().endsWith('/api/tutor/ask') && request.method() === 'POST');
      const received = page.waitForResponse(response => response.url().endsWith('/api/tutor/ask') && response.request().method() === 'POST');
      await tutor.getByRole('button', { name: 'Send' }).click();
      expect((await sent).postDataJSON()).toMatchObject({ courseId: createdCourseId, weekId: studioWeek.id, lessonId: firstStudioLesson.id, language });
      const response = await received;
      expect(response.ok()).toBe(true);
      const events = (await response.text()).split('\n').filter(line => line.startsWith('data: ')).map(line => JSON.parse(line.slice(6)));
      expect(events.at(-1)?.reply).toMatchObject({ needsContext: false, context: { courseId: createdCourseId, weekId: studioWeek.id, lessonId: firstStudioLesson.id } });
      await expect(tutor.getByRole('button', { name: 'New chat' })).toBeEnabled();
    }
    await courseSelect.selectOption(secondTutorCourseId);
    await expect(weekSelect).toHaveValue('');
    await expect(lessonSelect).toHaveValue('');
    await expect(tutor.getByText('Explain gradient descent', { exact: true })).toHaveCount(0);
    for (const width of [1280, 768, 360]) {
      await page.setViewportSize({ width, height: 900 });
      const heading = await tutor.getByText('One AI Tutor', { exact: true }).boundingBox();
      const subtitle = await tutor.locator('.tutor-title-text small').boundingBox();
      expect(subtitle!.y).toBeGreaterThanOrEqual(heading!.y + heading!.height);
      await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
    }
    await page.setViewportSize({ width: 1280, height: 900 });

    await page.goto('/app/admin/login');
    await expect(page).toHaveURL(/\/login\/admin$/);
    await expect(page.getByRole('heading', { name: 'Admin sign in' })).toBeVisible();
    await expect(page.getByText(/Currently signed in as student/)).toBeVisible();

    // Admin archives course -> removed from public & student portals and moved to Archived filter
    await page.getByLabel('Email address').fill(adminEmail);
    await page.getByLabel('Password', { exact: true }).fill(password);
    await page.getByRole('button', { name: 'Sign in' }).click();
    await page.getByRole('link', { name: 'Courses & lessons' }).click();
    const adminEditCard = page.locator('article.card').filter({ has: page.getByRole('heading', { name: courseTitle, exact: true }) });
    await adminEditCard.getByRole('button', { name: 'Edit course' }).click();
    await adminEditCard.getByLabel(/Upload thumbnail image/).setInputFiles({
      name: 'studio-cover-v2.png',
      mimeType: 'image/png',
      buffer: pngBytes,
    });
    await adminEditCard.getByRole('button', { name: 'Upload / replace thumbnail' }).click();
    await expect(adminEditCard.getByText('Course thumbnail uploaded.')).toBeVisible();
    const afterUpdateCatalog = await (await page.request.get('/api/courses')).json() as { id: string; thumbnail: string }[];
    const updatedPublicEntry = afterUpdateCatalog.find(c => c.id === createdCourse.id);
    expect(updatedPublicEntry).toBeDefined();
    expect(updatedPublicEntry!.thumbnail).not.toBe(liveCourse!.thumbnail);

    await adminEditCard.getByRole('button', { name: 'Archive course' }).click();
    await expect(adminEditCard).toHaveCount(0);
    await page.getByRole('tab', { name: /^Archived \(/ }).click();
    await expect(adminEditCard.getByRole('button', { name: 'Restore course' })).toBeVisible();
    const afterArchiveCatalog = await (await page.request.get('/api/courses')).json() as { id: string }[];
    expect(afterArchiveCatalog.some(c => c.id === createdCourse.id)).toBe(false);
    await page.goto('/courses/' + slug);
    await expect(page.getByRole('heading', { name: 'Page not found' })).toBeVisible();
    await expect(page.locator('meta[name="robots"]')).toHaveAttribute('content', 'noindex');

    expect(failedApiCalls).toEqual([]);
  } finally {
    const users = await db.user.findMany({ where: { email: { startsWith: prefix } }, select: { id: true } });
    await db.auditLog.deleteMany({ where: { actorId: { in: users.map(u => u.id) } } });
    await db.contentApproval.deleteMany({ where: { actorId: { in: users.map(u => u.id) } } });
    await db.user.deleteMany({ where: { email: { startsWith: prefix } } });
    if (secondTutorCourseId) await db.course.deleteMany({ where: { id: secondTutorCourseId } });
    if (createdCourseId) await db.course.deleteMany({ where: { id: createdCourseId } });
    await db.$disconnect();
  }
});

test('portal browser refresh, session restoration, deep links, role boundaries, and API 404/retry handling', async ({ page, context }) => {
  test.setTimeout(90000);
  const prefix = 'browser-' + randomBytes(6).toString('hex');
  const password = randomBytes(18).toString('hex');
  const passwordHash = await bcrypt.hash(password, 12);
  const db = new PrismaClient({ adapter: new PrismaPg({ connectionString: process.env.DATABASE_URL }) });
  let createdCourseId = '';

  try {
    const adminEmail = prefix + '-admin@example.invalid';
    const facultyEmail = prefix + '-faculty@example.invalid';
    const studentEmail = prefix + '-student@example.invalid';

    const adminUser = await db.user.create({ data: { name: 'Refresh Admin', email: adminEmail, passwordHash, roleName: 'ADMIN' } });
    const facultyUser = await db.user.create({ data: { name: 'Refresh Faculty', email: facultyEmail, passwordHash, roleName: 'FACULTY', faculty: { create: {} } } });
    const studentUser = await db.user.create({ data: { name: 'Refresh Student', email: studentEmail, passwordHash, roleName: 'STUDENT', student: { create: {} } } });
    const course = await createAdminCourseFixture(db, prefix, adminUser.id, facultyUser.id);
    createdCourseId = course.id;
    const day1 = course.modules[0].lessons.find(l => l.day === 1)!;
    await db.enrollment.create({ data: { courseId: course.id, studentId: studentUser.id, facultyId: facultyUser.id } });

    const api404 = await page.request.get('/api/missing-route-check', { headers: { Accept: 'text/html' } });
    expect(api404.status()).toBe(404);
    expect(await api404.json()).toEqual({ error: 'Endpoint unavailable' });

    // === ADMIN REFRESH FLOWS ===
    await page.goto('/admin');
    await expect(page).toHaveURL(/\/login\/admin$/);
    await page.getByLabel('Email address').fill(adminEmail);
    await page.getByLabel('Password', { exact: true }).fill(password);
    await page.getByRole('button', { name: 'Sign in' }).click();
    await expect(page.getByRole('heading', { name: 'Platform overview' })).toBeVisible();

    await page.getByRole('link', { name: 'Courses & lessons' }).click();
    await expect(page.getByText('Content Management Analytics & Bulk Publishing')).toBeVisible();
    await page.reload();
    await expect(page).toHaveURL(/\/app\/courses/);
    await expect(page.getByText('Content Management Analytics & Bulk Publishing')).toBeVisible();

    await page.getByRole('link', { name: course.title }).click();
    await expect(page).toHaveURL(new RegExp('/app/courses/' + course.id));
    await page.reload();
    await expect(page).toHaveURL(new RegExp('/app/courses/' + course.id));
    await expect(page.getByText('Course builder settings & completion rules')).toBeVisible();

    await page.getByText('Week 1 · AI Foundations', { exact: true }).click();
    await page.getByRole('button', { name: 'Edit lesson', exact: true }).first().click();
    await expect(page.getByText('Edit day 1', { exact: true })).toBeVisible();
    await page.reload();
    await expect(page.getByText('Edit day 1', { exact: true })).toBeVisible();

    const day2 = course.modules[0].lessons.find(l => l.day === 2)!;
    const legacyContent = {
      introduction: 'Existing introduction',
      theoryEn: ['Existing theory'],
      visual: { kind: 'flow', title: { en: 'Legacy visual', te: 'Legacy visual' } },
      importedMetadata: { source: 'legacy' },
    };
    await db.lesson.update({ where: { id: day2.id }, data: { content: legacyContent } });
    await page.getByRole('button', { name: 'Edit lesson', exact: true }).nth(1).click();
    const legacyEditor = page.locator('details.editor').filter({ has: page.getByText('Edit day 2', { exact: true }) });
    const introduction = legacyEditor.getByRole('textbox', { name: 'Introduction (English)', exact: true });
    await expect(introduction).toHaveValue(legacyContent.introduction);
    await page.reload();
    await expect(introduction).toHaveValue(legacyContent.introduction);
    await introduction.fill('Edited introduction');
    await legacyEditor.getByRole('button', { name: 'Save changes' }).click();
    await expect(legacyEditor.getByText('Saved.', { exact: true })).toBeVisible();
    expect((await db.lesson.findUniqueOrThrow({ where: { id: day2.id } })).content)
      .toEqual({ ...legacyContent, introduction: 'Edited introduction' });
    await db.lesson.update({ where: { id: day2.id }, data: { content: curriculum[1].content } });

    await page.getByRole('button', { name: 'Open studio' }).first().click();
    await expect(page.getByRole('heading', { name: /Day 1 · Introduction to Artificial Intelligence/ })).toBeVisible();
    await page.reload();
    await expect(page.getByRole('heading', { name: /Day 1 · Introduction to Artificial Intelligence/ })).toBeVisible();

    for (const [path, heading] of [
      ['/app/students', 'Students and performance'],
      ['/app/assignments', 'Assignments'],
      ['/app/attendance', 'Daily attendance'],
      ['/app/certificates', 'Certificate management'],
    ] as const) {
      await page.goto(path);
      await expect(page.getByRole('heading', { name: heading })).toBeVisible();
      await page.reload();
      await expect(page).toHaveURL(new RegExp(path.replace('/', '\\/')));
      await expect(page.getByRole('heading', { name: heading })).toBeVisible();
    }

    await page.goto('/app/nonexistent-admin-route');
    await expect(page.getByRole('heading', { name: 'Page not found' })).toBeVisible();

    await context.clearCookies();
    await page.goto('/app/courses/' + course.id);
    await expect(page).toHaveURL(new RegExp('/login/admin\\?next=.*courses'));
    await page.getByLabel('Email address').fill(adminEmail);
    await page.getByLabel('Password', { exact: true }).fill(password);
    await page.getByRole('button', { name: 'Sign in' }).click();
    await expect(page).toHaveURL(new RegExp('/app/courses/' + course.id));
    await expect(page.getByText('Course builder settings & completion rules')).toBeVisible();
    await page.getByRole('button', { name: 'Sign out' }).click();

    // === FACULTY REFRESH & TEMPORARY FAILURE FLOWS ===
    await page.goto('/login/faculty');
    await page.getByLabel('Email address').fill(facultyEmail);
    await page.getByLabel('Password', { exact: true }).fill(password);
    await page.getByRole('button', { name: 'Sign in' }).click();
    await expect(page.getByRole('heading', { name: 'Faculty overview' })).toBeVisible();
    await page.reload();
    await expect(page.getByRole('heading', { name: 'Faculty overview' })).toBeVisible();

    await page.getByRole('link', { name: 'Students & reports' }).click();
    await expect(page.getByText('Refresh Student · ' + course.title)).toBeVisible();

    let failOnce = true;
    await page.route('**/api/auth/refresh?restore=1', route => {
      if (failOnce) {
        failOnce = false;
        void route.fulfill({ status: 503, contentType: 'application/json', body: '{"error":"Temporary outage"}' });
      } else {
        void route.continue();
      }
    });
    await page.reload();
    await expect(page.getByRole('heading', { name: 'Unable to restore session' })).toBeVisible();
    await page.getByRole('button', { name: 'Retry' }).click();
    await expect(page).toHaveURL(/\/app\/students/);
    await expect(page.getByText('Refresh Student · ' + course.title)).toBeVisible();
    await page.unroute('**/api/auth/refresh?restore=1');

    await page.route('**/api/auth/me', route => route.fulfill({
      status: 503, json: { error: 'Temporary profile outage' },
    }));
    await page.reload();
    await expect(page.getByRole('heading', { name: 'Unable to restore session' })).toBeVisible();
    await expect(page).toHaveURL(/\/app\/students$/);
    await page.unroute('**/api/auth/me');
    await page.getByRole('button', { name: 'Retry' }).click();
    await expect(page.getByText('Refresh Student · ' + course.title)).toBeVisible();

    await page.goto('/app/users');
    await expect(page.getByRole('heading', { name: 'Access denied' })).toBeVisible();
    await page.getByRole('button', { name: 'Sign out' }).click();

    // === STUDENT REFRESH, BACK/FORWARD, SECTION PERSISTENCE & MOBILE FLOWS ===
    await page.goto('/login/student');
    await page.getByLabel('Email address').fill(studentEmail);
    await page.getByLabel('Password', { exact: true }).fill(password);
    await page.getByRole('button', { name: 'Sign in' }).click();
    await expect(page.getByRole('heading', { name: 'Welcome, Refresh' })).toBeVisible();
    await page.reload();
    await expect(page.getByRole('heading', { name: 'Welcome, Refresh' })).toBeVisible();

    let refreshCalls = 0;
    await page.route('**/api/auth/refresh?restore=1', route => {
      refreshCalls++;
      return route.continue();
    });
    const protectedEndpoints = /\/api\/learning\/(courses|notifications)$/;
    let firstToken: string | undefined;
    await page.route(protectedEndpoints, async route => {
      const authorization = await route.request().headerValue('authorization') ?? '';
      firstToken ??= authorization;
      if (authorization === firstToken) return route.fulfill({ status: 401, json: { error: 'Your session has expired' } });
      return route.continue();
    });
    await page.reload();
    await expect(page.getByRole('heading', { name: 'Welcome, Refresh' })).toBeVisible();
    expect(refreshCalls).toBe(2); // One bootstrap request and one recovery for both 401s.
    await page.unroute(protectedEndpoints);
    await page.unroute('**/api/auth/refresh?restore=1');

    // Bring the browser clock close to the token's real expiry and trigger the online check.
    await page.clock.setFixedTime(new Date(Date.now() + 14 * 60_000));
    const renewed = page.waitForResponse(result => result.url().endsWith('/api/auth/refresh?restore=1'));
    await page.evaluate(() => window.dispatchEvent(new Event('online')));
    expect((await renewed).status()).toBe(200);
    await expect(page.getByRole('heading', { name: 'Welcome, Refresh' })).toBeVisible();
    await page.clock.setFixedTime(new Date());

    const secondTab = await context.newPage();
    try {
      await Promise.all([page.reload(), secondTab.goto('/app/courses/' + course.id)]);
      await expect(page.getByRole('heading', { name: 'Welcome, Refresh' })).toBeVisible();
      await expect(secondTab.getByRole('heading', { name: course.title })).toBeVisible();
    } finally {
      await secondTab.close();
    }

    await page.getByRole('link', { name: 'Open course' }).click();
    await expect(page).toHaveURL(new RegExp('/app/courses/' + course.id));
    await page.reload();
    await expect(page.getByRole('heading', { name: course.title })).toBeVisible();

    await page.goto('/app/lessons/' + day1.id);
    await page.getByRole('button', { name: 'Prompts', exact: true }).click();
    await expect(page).toHaveURL(/tab=Prompts/);
    await expect(page.getByRole('button', { name: 'Copy prompt' }).first()).toBeVisible();
    await page.reload();
    await expect(page).toHaveURL(/tab=Prompts/);
    await expect(page.getByRole('button', { name: 'Copy prompt' }).first()).toBeVisible();

    await page.getByRole('link', { name: 'AI Tutor' }).click();
    await expect(page).toHaveURL(/\/app\/tutor/);
    await expect(page.getByRole('heading', { name: 'AI Tutor' })).toBeVisible();
    await page.reload();
    await expect(page.getByRole('heading', { name: 'AI Tutor' })).toBeVisible();

    await page.getByRole('link', { name: 'Assignments' }).click();
    await expect(page.getByRole('heading', { name: 'Assignments' })).toBeVisible();
    await page.getByRole('link', { name: 'Assessments' }).click();
    await expect(page.getByRole('heading', { name: 'Assessments' })).toBeVisible();
    await page.reload();
    await expect(page.getByRole('heading', { name: 'Assessments' })).toBeVisible();

    await page.goBack();
    await expect(page).toHaveURL(/\/app\/assignments/);
    await expect(page.getByRole('heading', { name: 'Assignments' })).toBeVisible();
    await page.goForward();
    await expect(page).toHaveURL(/\/app\/quizzes/);
    await expect(page.getByRole('heading', { name: 'Assessments' })).toBeVisible();

    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto('/app/assignments');
    await expect(page.getByRole('heading', { name: 'Assignments' })).toBeVisible();
    await page.reload();
    await expect(page).toHaveURL(/\/app\/assignments/);
    await expect(page.getByRole('heading', { name: 'Assignments' })).toBeVisible();

    await page.goto('/app/users');
    await expect(page.getByRole('heading', { name: 'Access denied' })).toBeVisible();
    await page.goto('/app/lessons/nonexistent-lesson-xyz');
    await expect(page.getByRole('heading', { name: 'Resource not found' })).toBeVisible();
    await page.goto('/app/unknown-student-path-xyz');
    await expect(page.getByRole('heading', { name: 'Page not found' })).toBeVisible();

    // Signing into a different portal preserves the current student's session.
    const adminTab = await context.newPage();
    try {
      await adminTab.goto('/login/admin');
      await adminTab.getByLabel('Email address').fill(adminEmail);
      await adminTab.getByLabel('Password', { exact: true }).fill(password);
      await adminTab.getByRole('button', { name: 'Sign in' }).click();
      await expect(adminTab.getByRole('heading', { name: 'Platform overview' })).toBeVisible();
      const deepLink = '/app/assessments?view=all#results';
      await page.goto(deepLink);
      await expect(page).toHaveURL(/\/app\/assessments\?view=all#results$/);
      await expect(page.getByRole('heading', { name: 'Assessments' })).toBeVisible();
      await expect(page.getByText('Take a knowledge check or review your completed attempts.')).toBeVisible();
    } finally {
      await adminTab.close();
    }
  } finally {
    const users = await db.user.findMany({ where: { email: { startsWith: prefix } }, select: { id: true } });
    await db.auditLog.deleteMany({ where: { actorId: { in: users.map(u => u.id) } } });
    await db.contentApproval.deleteMany({ where: { actorId: { in: users.map(u => u.id) } } });
    await db.user.deleteMany({ where: { email: { startsWith: prefix } } });
    if (createdCourseId) await db.course.deleteMany({ where: { id: createdCourseId } });
    await db.$disconnect();
  }
});
