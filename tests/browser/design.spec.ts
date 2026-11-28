import { randomBytes } from 'node:crypto';
import { mkdir } from 'node:fs/promises';
import { resolve } from 'node:path';
import 'dotenv/config';
import bcrypt from 'bcryptjs';
import { expect, test } from '@playwright/test';
import { PrismaClient } from '@prisma/client';
import { PrismaPg } from '@prisma/adapter-pg';

test.use({ launchOptions: { args: ['--enable-unsafe-swiftshader'] } });
const widths = [320, 360, 375, 390, 430, 768, 1024, 1440];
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
  const catalog = (await (await catalogResponse).json()) as { title: string }[];
  await expect(
    page.getByRole('heading', {
      name: 'Build Your Future With Artificial Intelligence',
    }),
  ).toBeVisible();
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
  expect(errors).toEqual([]);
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
