import { randomBytes } from 'node:crypto';
import { mkdir } from 'node:fs/promises';
import { resolve } from 'node:path';
import 'dotenv/config';
import bcrypt from 'bcryptjs';
import { expect, test } from '@playwright/test';
import { PrismaClient } from '@prisma/client';
import { PrismaPg } from '@prisma/adapter-pg';

test.use({ launchOptions: { args: ['--enable-unsafe-swiftshader'] } });
const widths = [320, 360, 375, 390, 414, 430, 768, 1024, 1280, 1440, 1920];
async function screenshotPath(name: string) {
  const directory =
    process.env.CAPTURE_UI === 'true'
      ? resolve('docs/screenshots')
      : test.info().outputDir;
  await mkdir(directory, { recursive: true });
  return resolve(directory, name + '.png');
}

test('landing renders a real desktop scene, mobile fallback and API courses at every requested width', async ({
  page,
}) => {
  test.setTimeout(90000);
  const errors: string[] = [];
  page.on('pageerror', (error) => errors.push(error.message));
  const catalogResponse = page.waitForResponse((response) =>
    response.url().endsWith('/api/courses'),
  );
  await page.goto('/');
  const intro = page.getByRole('dialog', { name: 'Welcome to One AI Training Center' });
  const catalog = (await (await catalogResponse).json()) as { title: string }[];
  await expect(
    page.getByRole('heading', {
      name: 'Build Your Future With Artificial Intelligence',
    }),
  ).toBeVisible();
  const agentLogos = page.locator('.hero-assistants img');
  await expect(agentLogos).toHaveCount(8);
  await expect.poll(async () => agentLogos.evaluateAll(imgs => imgs.every(
    img => (img as HTMLImageElement).complete && (img as HTMLImageElement).naturalWidth > 0,
  ))).toBe(true);
  for (const agentName of ['ChatGPT', 'Claude', 'Gemini', 'Grok', 'Perplexity', 'Copilot', 'DeepSeek', 'Cursor']) {
    await expect(page.locator('.hero-assistants').getByText(agentName, { exact: true })).toBeVisible();
  }
  if (catalog.length)
    await expect(page.locator('.premium-course h3')).toHaveText(
      catalog.map((course) => course.title),
    );
  else
    await expect(
      page.getByText('No courses available yet. New training programs will be announced soon.'),
    ).toBeAttached();
  for (const width of widths) {
    await page.setViewportSize({ width, height: 1000 });
    await expect
      .poll(() => page.evaluate(() => document.documentElement.scrollWidth))
      .toBeLessThanOrEqual(width);
    if (width < 601)
      await expect(page.locator('[data-scene="fallback"]')).toBeVisible();
  }
  await expect(page.locator('[data-scene="webgl"] canvas')).toBeVisible({
    timeout: 20000,
  });
  await page.setViewportSize({ width: 1440, height: 1000 });
  for (const section of await page.locator('.premium-section').all()) {
    await section.scrollIntoViewIfNeeded();
    await page.waitForTimeout(100);
  }
  await page.evaluate(() => window.scrollTo({ top: 0, behavior: 'instant' }));
  await page.waitForTimeout(500);
  await page.screenshot({
    path: await screenshotPath('landing-desktop'),
    fullPage: true,
    animations: 'disabled',
  });
  await page.setViewportSize({ width: 375, height: 900 });
  await page
    .getByRole('button', { name: 'Open navigation', exact: true })
    .click();
  await expect(
    page.getByRole('navigation', { name: 'Main navigation' }),
  ).toBeVisible();
  await page
    .getByRole('button', { name: 'Close navigation', exact: true })
    .click();
  await page.screenshot({
    path: await screenshotPath('landing-mobile'),
    fullPage: true,
    animations: 'disabled',
  });
  await page.setViewportSize({ width: 1440, height: 1000 });
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await expect(page.locator('[data-scene="fallback"]')).toBeVisible();
  await expect(page.locator('canvas')).toHaveCount(0);
  await page.reload();
  await expect(page.locator('.premium-hero')).toBeVisible();
  await expect(intro).toBeHidden();
  expect(errors).toEqual([]);
});

test('homepage introduction dismisses itself, respects reduced motion and skips deep links', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto('/', { waitUntil: 'commit' });
  const intro = page.locator('.home-intro');
  await expect(intro).toBeVisible();
  await expect(intro).toBeHidden({ timeout: 6000 });
  await page.reload();
  await expect(page.locator('.premium-hero')).toBeVisible();
  await expect(intro).toBeHidden();
  await page.evaluate(() => sessionStorage.removeItem('one-ai-home-intro'));
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await page.reload();
  await expect(page.locator('.premium-hero')).toBeVisible();
  await expect(intro).toBeHidden();
  await page.emulateMedia({ reducedMotion: 'no-preference' });
  await page.goto('/curriculum');
  await expect(page.getByRole('heading', { name: 'Courses & curriculum' })).toBeVisible();
  await page.getByLabel('One AI Training Center home').first().click();
  await expect(page.locator('.premium-hero')).toBeVisible();
  await expect(intro).toBeHidden();
  await page.goto('/', { waitUntil: 'commit' });
  await page.getByRole('button', { name: 'Skip intro' }).click();
  await expect(intro).toBeHidden();
});

test('public information and access pages fit narrow screens and wide desktops', async ({ page }) => {
  const routes = ['/about', '/benefits', '/contact', '/curriculum', '/program', '/methodology',
    '/register', '/login/student', '/login/faculty', '/login/admin', '/verify'];
  for (const route of routes) {
    await page.goto(route);
    await expect(page.getByRole('heading', { level: 1 }).first()).toBeVisible();
    for (const width of widths) {
      await page.setViewportSize({ width, height: 900 });
      expect(await page.evaluate(() => document.documentElement.scrollWidth), route).toBeLessThanOrEqual(width);
    }
  }
});

test('admin, faculty and student portals remain usable at all requested widths', async ({
  page,
}) => {
  test.setTimeout(120000);
  const db = new PrismaClient({
    adapter: new PrismaPg({ connectionString: process.env.DATABASE_URL }),
  });
  const prefix = 'design-' + randomBytes(8).toString('hex');
  const password = randomBytes(12).toString('hex');
  const passwordHash = await bcrypt.hash(password, 12);
  const errors: string[] = [];
  page.on('pageerror', (error) => errors.push(error.message));
  try {
    for (const role of ['ADMIN', 'FACULTY', 'STUDENT'] as const) {
      const email = prefix + '-' + role.toLowerCase() + '@example.invalid';
      await db.user.create({
        data: {
          name: 'Design ' + role,
          email,
          passwordHash,
          roleName: role,
          ...(role === 'FACULTY'
            ? { faculty: { create: {} } }
            : role === 'STUDENT'
              ? { student: { create: {} } }
              : {}),
        },
      });
      await page.setViewportSize({ width: 1440, height: 1000 });
      await page.goto('/login/' + role.toLowerCase());
      await page.getByLabel('Email address').fill(email);
      await page.getByLabel('Password', { exact: true }).fill(password);
      await page.getByRole('button', { name: 'Sign in', exact: true }).click();
      await expect(
        page.getByRole('heading', {
          name:
            role === 'ADMIN'
              ? 'Platform overview'
              : role === 'FACULTY'
                ? 'Faculty overview'
                : 'Welcome, Design',
        }),
      ).toBeVisible();
      await page.getByRole('button', { name: 'Collapse navigation' }).click();
      await expect(page.locator('.portal')).toHaveClass(/portal-collapsed/);
      await page.getByRole('button', { name: 'Expand navigation' }).click();
      const routes = await page.getByRole('navigation', { name: 'Portal navigation' })
        .getByRole('link').evaluateAll(links => links.map(link => link.getAttribute('href')!));
      for (const route of routes) {
        await page.goto(route);
        await expect(page.locator('.portal-main h1').first()).toBeVisible();
        for (const width of widths) {
          await page.setViewportSize({ width, height: 900 });
          expect(await page.evaluate(() => document.documentElement.scrollWidth), route).toBeLessThanOrEqual(width);
        }
      }
      await page.goto('/app');
      await expect(page.locator('.portal-main h1').first()).toBeVisible();
      for (const width of widths) {
        await page.setViewportSize({ width, height: 1000 });
        await expect
          .poll(() => page.evaluate(() => document.documentElement.scrollWidth))
          .toBeLessThanOrEqual(width);
      }
      await page.screenshot({
        path: await screenshotPath(role.toLowerCase() + '-desktop'),
        fullPage: true,
        animations: 'disabled',
      });
      await page.setViewportSize({ width: 375, height: 900 });
      await page
        .getByRole('button', { name: 'Open navigation', exact: true })
        .click();
      await expect(
        page.getByRole('navigation', { name: 'Portal navigation' }),
      ).toBeVisible();
      await page.keyboard.press('Escape');
      await expect(page.locator('.sidebar')).not.toBeVisible();
      await page.screenshot({
        path: await screenshotPath(role.toLowerCase() + '-mobile'),
        fullPage: true,
        animations: 'disabled',
      });
      await page
        .getByRole('button', { name: 'Open navigation', exact: true })
        .click();
      await page.getByRole('button', { name: 'Sign out', exact: true }).click();
      await expect(
        page.getByRole('heading', {
          name: 'Build Your Future With Artificial Intelligence',
        }),
      ).toBeVisible();
    }
    expect(errors).toEqual([]);
  } finally {
    await db.user.deleteMany({ where: { email: { startsWith: prefix } } });
    await db.$disconnect();
  }
});
