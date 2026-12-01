import { randomBytes } from 'node:crypto';
import 'dotenv/config';
import bcrypt from 'bcryptjs';
import { expect, test } from '@playwright/test';
import { PrismaClient } from '@prisma/client';
import { PrismaPg } from '@prisma/adapter-pg';

test('admin previews/publishes AI assessments and student completes multi-type assessment with save/resume', async ({ page }) => {
  const prefix = 'autoquiz-ui-' + randomBytes(6).toString('hex');
  const adminEmail = prefix + '-admin@example.invalid';
  const studentEmail = prefix + '-student@example.invalid';
  const password = randomBytes(18).toString('hex');
  const passwordHash = await bcrypt.hash(password, 12);
  const db = new PrismaClient({ adapter: new PrismaPg({ connectionString: process.env.DATABASE_URL }) });

  let courseId = '';
  try {
    const adminUser = await db.user.create({
      data: { name: 'Assessment Admin', email: adminEmail, passwordHash, roleName: 'ADMIN' },
    });
    const studentUser = await db.user.create({
      data: { name: 'Assessment Student', email: studentEmail, passwordHash, roleName: 'STUDENT', student: { create: {} } },
    });

    const course = await db.course.create({
      data: {
        title: 'AI Assessments E2E ' + prefix.slice(-4),
        slug: prefix + '-course',
        description: 'End-to-end automatic assessment verification.',
        duration: 7,
        published: true,
        status: 'PUBLISHED',
        publicVisible: false,
        isSystemSeed: false,
        strictDays: false,
        createdById: adminUser.id,
        modules: {
          create: [{
            title: 'Week 1',
            position: 1,
            lessons: {
              create: [{
                day: 1,
                title: 'Transformers & Attention',
                visible: true,
                managed: true,
                draftState: 'PUBLISHED',
                draft: [],
                live: [{
                  id: '33333333-3333-4333-8333-333333333301',
                  kind: 'English theory',
                  title: 'Attention Theory',
                  en: 'Self-attention computes dot-product relevance between Queries, Keys, and Values.',
                  te: 'సెల్ఫ్-అటెన్షన్ ముఖ్య భావనలు.',
                  required: false,
                  url: '',
                  duration: 0,
                  files: [],
                  approval: false,
                  minMarks: 0,
                  aiGenerated: false,
                }],
                content: {},
              }],
            },
          }],
        },
      },
      include: { modules: { include: { lessons: true } } },
    });
    courseId = course.id;
    const mod = course.modules[0];
    const lesson = mod.lessons[0];

    await db.enrollment.create({ data: { courseId: course.id, studentId: studentUser.id } });

    const readyDraft = await db.quiz.create({
      data: {
        courseId: course.id,
        moduleId: mod.id,
        lessonId: lesson.id,
        title: 'Day 1 · Attention AI Assessment',
        generationSource: 'AI_FILE',
        status: 'READY',
        isPublished: false,
        durationSeconds: 900,
        passPercent: 70,
        maxAttempts: 3,
        totalMarks: 5,
        required: true,
        revision: 1,
        language: 'English',
        learningObjectives: ['Explain Query, Key, and Value vectors'],
        keyConcepts: ['Self-attention', 'Queries', 'Keys', 'Values'],
        questions: {
          create: [
            {
              position: 1,
              revision: 1,
              questionType: 'MCQ',
              difficulty: 'FOUNDATION',
              marks: 2,
              topic: 'Attention Mechanism',
              sourceReference: 'attention.pdf · Page 1',
              text: 'Which components does scaled dot-product attention compare to calculate weights?',
              explanation: 'Queries and Keys are multiplied to score attention weights.',
              correctAnswerText: 'Queries and Keys',
              options: {
                create: [
                  { position: 1, text: 'Queries and Keys', correct: true },
                  { position: 2, text: 'Loss and Epoch', correct: false },
                  { position: 3, text: 'CSS and HTML', correct: false },
                  { position: 4, text: 'Disk and Port', correct: false },
                ],
              },
            },
            {
              position: 2,
              revision: 1,
              questionType: 'FILL_BLANK',
              difficulty: 'INTERMEDIATE',
              marks: 1,
              topic: 'Weighted output',
              sourceReference: 'attention.pdf · Page 1',
              text: 'Attention weights are used to combine the ____ vectors into output representations.',
              explanation: 'Weights scale the Value vectors.',
              correctAnswerText: 'Value',
            },
            {
              position: 3,
              revision: 1,
              questionType: 'SHORT_ANSWER',
              difficulty: 'ADVANCED',
              marks: 2,
              topic: 'Self-attention purpose',
              sourceReference: 'attention.pdf · Page 2',
              text: 'Briefly state why self-attention helps models capture long-range relationships.',
              explanation: 'Every token attends directly to every other token in one step.',
              correctAnswerText: 'Direct token-to-token attention across sequence positions',
              rubric: 'Must mention direct token interactions or long-range context across positions.',
            },
          ],
        },
      },
    });

    await db.contentProcessingJob.create({
      data: {
        courseId: course.id,
        moduleId: mod.id,
        lessonId: lesson.id,
        assessmentId: readyDraft.id,
        sourceKind: 'FILE',
        sourceName: 'attention.pdf',
        sourceHash: 'ui-e2e-' + prefix,
        status: 'READY',
        progress: 100,
        stageMessage: 'Assessment v1 ready for admin review.',
        durationMs: 1450,
        completedAt: new Date(),
      },
    });

    // 1. Admin logs in, inspects System Settings & Course Studio AI Pipeline, previews & publishes assessment
    await page.goto('/login/admin');
    await page.getByLabel('Email address').fill(adminEmail);
    await page.getByLabel('Password', { exact: true }).fill(password);
    await page.getByRole('button', { name: 'Sign in' }).click();
    await expect(page.getByRole('heading', { name: 'Platform overview' })).toBeVisible({ timeout: 15000 });

    await page.goto('/app/settings');
    await expect(page.getByRole('heading', { name: 'Automatic AI Assessment Settings' })).toBeVisible();
    await expect(page.getByRole('button', { name: 'Save assessment automation settings' })).toBeVisible();

    await page.goto('/app/courses/' + course.id + '?studio=' + lesson.id);
    await expect(page.getByText('AI Automatic Assessment Pipeline & Generated Quizzes')).toBeVisible();
    await expect(page.getByText('Day 1 · Attention AI Assessment')).toBeVisible();
    await page.getByRole('button', { name: 'Preview questions' }).click();
    await expect(page.getByRole('dialog', { name: /Preview Day 1 · Attention AI Assessment/i })).toBeVisible();
    await expect(page.getByText(/attention\.pdf · Page 1/).first()).toBeVisible();
    await page.getByRole('button', { name: 'Close preview' }).click();

    await page.getByRole('button', { name: 'Publish assessment' }).click();
    await expect(page.getByText('Assessment published to students.')).toBeVisible();
    await page.getByRole('button', { name: 'Sign out' }).click();

    // 2. Student logs in, refreshes safely inside assessments, saves draft answers, reloads, resumes, and submits
    await page.goto('/login/student');
    await page.getByLabel('Email address').fill(studentEmail);
    await page.getByLabel('Password', { exact: true }).fill(password);
    await page.getByRole('button', { name: 'Sign in' }).click();
    await expect(page.getByRole('heading', { name: 'Welcome, Assessment' })).toBeVisible({ timeout: 15000 });

    await page.goto('/app/assessments');
    await expect(page.getByRole('heading', { name: 'Day 1 · Attention AI Assessment' })).toBeVisible({ timeout: 10000 });
    await page.reload();
    await expect(page.getByRole('heading', { name: 'Day 1 · Attention AI Assessment' })).toBeVisible({ timeout: 10000 });

    await page.getByRole('button', { name: /Start (Assessment|quiz)/i }).click();
    await expect(page.getByLabel('Question navigator')).toBeVisible();

    // Q1 (MCQ)
    await page.getByLabel('Queries and Keys').check();
    await page.getByRole('button', { name: 'Save answers' }).click();
    await expect(page.getByText(/Answers saved cleanly/)).toBeVisible();

    // Refresh mid-attempt and resume to verify draft persistence
    await page.reload();
    await page.getByRole('button', { name: /Resume (Assessment|quiz)/i }).click();
    await expect(page.getByLabel('Queries and Keys')).toBeChecked();

    // Q2 (Fill in blank)
    await page.getByRole('button', { name: 'Next question' }).click();
    await page.getByLabel('Your answer').fill('Value');

    // Q3 (Short answer)
    await page.getByRole('button', { name: 'Next question' }).click();
    await page.getByLabel('Your response').fill('Self-attention computes direct token interactions and context across all positions.');

    await page.getByRole('button', { name: 'Submit quiz' }).click();
    await expect(page.getByText(/You have answered 3 of 3 questions/)).toBeVisible();
    await page.getByRole('button', { name: 'Confirm & submit quiz' }).click();

    await expect(page.getByRole('heading', { name: /Answer review/ })).toBeVisible();
    await expect(page.getByText(/Source: attention\.pdf · Page 1/).first()).toBeVisible();
  } finally {
    const users = await db.user.findMany({ where: { email: { startsWith: prefix } }, select: { id: true } });
    await db.auditLog.deleteMany({ where: { actorId: { in: users.map(u => u.id) } } });
    await db.user.deleteMany({ where: { email: { startsWith: prefix } } });
    if (courseId) await db.course.deleteMany({ where: { id: courseId } });
    await db.$disconnect();
  }
});
