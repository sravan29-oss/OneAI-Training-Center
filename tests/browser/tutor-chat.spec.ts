import { randomBytes } from 'node:crypto';
import { PrismaClient } from '@prisma/client';
import { PrismaPg } from '@prisma/adapter-pg';
import { expect, test } from '@playwright/test';

test('general tutor works without enrollment, streams responses and handles microphone denial', async ({ page, context }) => {
  const db = new PrismaClient({ adapter: new PrismaPg({ connectionString: process.env.DATABASE_URL }) });
  const email = 'chat-' + randomBytes(8).toString('hex') + '@example.invalid';
  const prompts: { question: string; courseId?: string; mode: string }[] = [];
  await page.route('**/api/tutor/status', route => route.fulfill({ json: { configured: true } }));
  let releaseRequest: (() => void) | undefined;
  await page.route('**/api/tutor/ask', async route => {
    const turn = route.request().postDataJSON();
    prompts.push(turn);
    if (turn.question === 'Please wait') {
      await new Promise<void>(resolve => { releaseRequest = resolve; });
      await route.abort().catch(() => {});
      return;
    }
    const event = (payload: unknown) => 'data: ' + JSON.stringify(payload) + '\n\n';
    const answer = 'Gravity **pulls** objects toward each other.';
    await route.fulfill({
      contentType: 'text/event-stream',
      body: event({ delta: 'Gravity ' }) + event({ delta: '**pulls** objects toward each other.' })
        + event({ reply: { configured: true, threadId: null, answer, citations: [] } }),
    });
  });
  try {
    await page.goto('/register');
    await page.getByLabel('Full name').fill('General Chat Learner');
    await page.getByLabel('Email address').fill(email);
    await page.getByLabel('Password', { exact: true }).fill(randomBytes(4).toString('hex'));
    await page.getByRole('button', { name: 'Create account' }).click();
    await expect(page).toHaveURL(/\/app$/);
    await page.getByRole('link', { name: 'AI Tutor', exact: true }).click();
    await expect(page.getByRole('combobox', { name: 'Course', exact: true })).toHaveValue('');
    const box = page.getByRole('textbox', { name: 'Tutor question' });
    await expect(box).toHaveAttribute('placeholder', 'Ask anything...');
    await page.getByRole('combobox', { name: 'Response mode' }).selectOption('conversation');
    await box.fill('What is gravity?');
    await box.press('End');
    await box.press('Shift+Enter');
    await expect(box).toHaveValue('What is gravity?\n');
    await box.press('Enter');
    await expect(page.locator('.tutor-msg-assistant strong').filter({ hasText: 'pulls' })).toBeVisible();
    expect(prompts[0]).toMatchObject({ question: 'What is gravity?', mode: 'conversation' });
    expect(prompts[0].courseId).toBeUndefined();

    await box.fill('Please wait');
    await box.press('Enter');
    await expect.poll(() => Boolean(releaseRequest)).toBe(true);
    await page.getByRole('button', { name: 'Stop generating' }).click();
    releaseRequest?.();
    await expect(page.getByRole('button', { name: 'Stop generating' })).toHaveCount(0);

    await page.setViewportSize({ width: 360, height: 800 });
    const cdp = await context.newCDPSession(page);
    await cdp.send('Browser.setPermission', {
      permission: { name: 'microphone' },
      setting: 'denied',
      origin: new URL(page.url()).origin,
    });
    await page.getByRole('button', { name: 'Start voice conversation' }).click();
    const room = page.getByRole('dialog', { name: 'Voice conversation' });
    await expect(room).toBeVisible();
    await expect(room.getByRole('alert')).toContainText('Microphone access was denied');
    await expect.poll(() => room.evaluate(element => element.scrollWidth - element.clientWidth)).toBeLessThanOrEqual(1);
    await room.getByRole('button', { name: 'End voice session' }).click();
    await expect(room).toHaveCount(0);
    await expect(box).toBeEditable();
  } finally {
    releaseRequest?.();
    await db.user.deleteMany({ where: { email } });
    await db.$disconnect();
  }
});
