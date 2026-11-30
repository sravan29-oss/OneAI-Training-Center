import { randomBytes } from 'node:crypto';
import 'dotenv/config';
import { expect, test } from '@playwright/test';
import { PrismaClient } from '@prisma/client';
import { PrismaPg } from '@prisma/adapter-pg';
import { teacherVoices, type TeacherVoiceRequest } from '../../shared/tutor-voice';

type SpeechMock = {
  languages: string[];
  calls: { text: string; lang: string; rate: number; voice: string }[];
  events: string[];
  boundary: (charIndex: number, seconds: number) => void;
  finish: () => void;
  fail: (error: string) => void;
  refreshVoices: () => void;
};

declare global {
  interface Window {
    tutorSpeechMock: SpeechMock;
    teacherAudioMock: { events: string[]; finish: () => void; speed: () => number | undefined };
  }
}

test.use({ actionTimeout: 8000 });

test('tutor voice playback follows message language, controls, scope, and browser capabilities', async ({ page }) => {
  test.setTimeout(60000);
  const db = new PrismaClient({ adapter: new PrismaPg({ connectionString: process.env.DATABASE_URL }) });
  const email = 'voice-' + randomBytes(8).toString('hex') + '@example.invalid';
  const english = 'A language model predicts a token from earlier text.';
  const telugu = 'కృత్రిమ మేధస్సు ఉదాహరణల నుండి నేర్చుకుంటుంది.';
  const errors: string[] = [];
  page.on('pageerror', error => errors.push(error.message));
  await page.addInitScript(() => {
    class Utterance {
      lang = '';
      rate = 1;
      voice?: { voiceURI: string };
      onstart?: () => void;
      onboundary?: (event: { charIndex: number; elapsedTime: number }) => void;
      onend?: (event: { elapsedTime: number }) => void;
      onerror?: (event: { error: string }) => void;
      constructor(readonly text: string) {}
    }
    let current: Utterance | undefined;
    const mock: SpeechMock = {
      languages: [], calls: [], events: [],
      boundary: (charIndex, elapsedTime) => current?.onboundary?.({ charIndex, elapsedTime }),
      finish: () => {
        const utterance = current;
        current = undefined;
        utterance?.onend?.({ elapsedTime: 12 });
      },
      fail: error => current?.onerror?.({ error }),
      refreshVoices: () => synth.dispatchEvent(new Event('voiceschanged')),
    };
    const synth = Object.assign(new EventTarget(), {
      paused: false,
      getVoices: () => mock.languages.map((lang, i) => ({ lang, name: lang, voiceURI: lang, default: i === 0 })),
      speak(utterance: Utterance) {
        current = utterance;
        mock.calls.push({ text: utterance.text, lang: utterance.lang, rate: utterance.rate, voice: utterance.voice?.voiceURI ?? '' });
        utterance.onstart?.();
      },
      pause() { this.paused = true; mock.events.push('pause'); },
      resume() { this.paused = false; mock.events.push('resume'); },
      cancel() {
        this.paused = false;
        mock.events.push('cancel');
        const previous = current;
        current = undefined;
        // Some browser engines report cancellation after a new message begins.
        queueMicrotask(() => previous?.onerror?.({ error: 'canceled' }));
      },
    });
    window.tutorSpeechMock = mock;
    Object.defineProperty(window, 'speechSynthesis', { configurable: true, value: synth });
    window.SpeechSynthesisUtterance = Utterance as unknown as typeof SpeechSynthesisUtterance;
  });

  const long = 'First, ' + 'use earlier words '.repeat(16) + 'to predict the next token.';
  const timestamp = new Date().toISOString();
  const course = { id: 'voice-course', title: 'Voice course', modules: [], enrollment: {}, published: true };
  const fixture = [{
    id: 'voice-thread', title: 'Voice thread', courseId: course.id, language: 'en', updatedAt: timestamp,
    messages: [
      { id: 'question', role: 'user', language: 'en', text: 'Explain language models.', createdAt: timestamp },
      { id: 'en-answer', role: 'assistant', language: 'en', provider: 'test-provider', createdAt: timestamp,
        citations: [{ source: 'Private citation identifier', kind: 'teaching_file' }],
        text: '## Token prediction\n\n' + english.replace(/\.$/, ' [1].') + ' See [the exercise](https://example.com/tutorial).\n\n' + long
          + '\n\n```js\nconst avoidReading = true;\n```\n\n{"metadata":"avoidReading"}\n\n## Sources\n\n- Internal citation list' },
      { id: 'te-answer', role: 'assistant', language: 'te', text: telugu, createdAt: timestamp },
    ],
  }];
  await page.route('**/api/learning/courses', route => route.fulfill({ json: [course] }));
  await page.route('**/api/tutor/threads?*', route => route.fulfill({ json: fixture }));
  await page.route('**/api/tutor/status', route => route.fulfill({ json: { configured: true, provider: 'test' } }));
  await page.route('**/api/tutor/ask', route => route.fulfill({ json: { threadId: null, answer: 'A token is a unit of text.' } }));

  try {
    await page.goto('/register');
    await page.getByLabel('Full name').fill('Voice Learner');
    await page.getByLabel('Email address').fill(email);
    await page.getByLabel('Password', { exact: true }).fill(randomBytes(4).toString('hex'));
    await page.getByRole('button', { name: 'Create account' }).click();
    await expect(page).toHaveURL(/\/app$/);
    await page.getByRole('link', { name: 'AI Tutor', exact: true }).click();
    const response = page.locator('.tutor-msg-assistant').filter({ hasText: 'A language model predicts' });
    const englishPlayer = response.getByRole('region', { name: 'Voice explanation' });
    const teluguPlayer = page.locator('.tutor-msg-assistant').filter({ hasText: telugu }).getByRole('region', { name: 'Voice explanation' });
    await expect(page.getByRole('region', { name: 'Voice explanation' })).toHaveCount(2);
    await expect(englishPlayer.getByRole('status')).toHaveText('Browser voices are loading or unavailable.');
    expect(await page.evaluate(() => window.tutorSpeechMock.calls)).toHaveLength(0);

    await page.evaluate(() => {
      window.tutorSpeechMock.languages = ['en-US', 'en-GB'];
      window.tutorSpeechMock.refreshVoices();
    });
    await expect(teluguPlayer.getByRole('status')).toHaveText('No Telugu voice is available on this device.');
    await expect(teluguPlayer.getByRole('button', { name: 'Play' })).toBeDisabled();
    await page.evaluate(() => {
      window.tutorSpeechMock.languages.push('te-IN');
      window.tutorSpeechMock.refreshVoices();
    });

    await page.getByRole('combobox', { name: 'Tutor language' }).selectOption('te');
    await englishPlayer.getByLabel('English voice', { exact: true }).selectOption('en-GB');
    await englishPlayer.getByLabel('Playback speed').selectOption('0.75');
    await englishPlayer.getByRole('button', { name: 'Play', exact: true }).click();
    expect(await page.evaluate(() => window.tutorSpeechMock.calls[0])).toEqual({ text: 'Token prediction', lang: 'en-GB', rate: 0.75, voice: 'en-GB' });
    await page.evaluate(() => window.tutorSpeechMock.boundary(7, 2.4));
    await expect(englishPlayer.locator('time')).toHaveText('0:02');
    await englishPlayer.getByRole('button', { name: 'Pause' }).click();
    await expect(englishPlayer.getByRole('status')).toHaveText('Paused');
    await englishPlayer.getByRole('button', { name: 'Resume' }).click();
    await englishPlayer.getByLabel('Playback speed').selectOption('1.25');
    await page.evaluate(() => window.tutorSpeechMock.finish());
    expect(await page.evaluate(() => window.tutorSpeechMock.calls[1])).toMatchObject({ text: english, rate: 1.25 });
    await teluguPlayer.getByRole('button', { name: 'Play', exact: true }).click();
    expect(await page.evaluate(() => window.tutorSpeechMock.events)).toEqual(['pause', 'resume', 'cancel']);
    expect(await page.evaluate(() => window.tutorSpeechMock.calls.at(-1))).toMatchObject({ text: telugu, lang: 'te-IN', rate: 1.25 });
    await expect(teluguPlayer.getByRole('status')).toHaveText('Playing');
    await teluguPlayer.getByRole('button', { name: 'Stop' }).click();
    await expect(teluguPlayer.getByRole('button', { name: 'Play' })).toBeEnabled();

    const replayStart = await page.evaluate(() => window.tutorSpeechMock.calls.length);
    await englishPlayer.getByRole('button', { name: 'Play', exact: true }).click();
    await page.evaluate(() => {
      for (let i = 0; i < 12; i++) window.tutorSpeechMock.finish();
    });
    await expect(englishPlayer.getByRole('progressbar')).toHaveAttribute('value', '100');
    const spoken = await page.evaluate(start => window.tutorSpeechMock.calls.slice(start).map(call => call.text).join(' '), replayStart);
    expect(spoken).toBe(['Token prediction', english, 'See the exercise.', long].join(' '));
    await expect(response.getByText('Private citation identifier')).toBeVisible();
    await expect(response.getByText('const avoidReading = true;', { exact: true })).toBeVisible();

    await page.setViewportSize({ width: 360, height: 800 });
    await expect.poll(() => englishPlayer.evaluate(element => element.scrollWidth - element.clientWidth)).toBeLessThanOrEqual(1);
    await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(360);
    await englishPlayer.getByRole('button', { name: 'Play', exact: true }).click();
    await page.evaluate(() => window.tutorSpeechMock.fail('voice-unavailable'));
    await expect(englishPlayer.getByRole('status')).toContainText('selected voice is unavailable');
    await englishPlayer.getByRole('button', { name: 'Play', exact: true }).click();
    const canceled = await page.evaluate(() => window.tutorSpeechMock.events.length);
    await page.getByRole('button', { name: 'Open navigation', exact: true }).click();
    await page.getByRole('link', { name: 'Overview', exact: true }).click();
    await expect.poll(() => page.evaluate(() => window.tutorSpeechMock.events.length)).toBe(canceled + 1);

    await page.getByRole('button', { name: 'Open navigation', exact: true }).click();
    await page.getByRole('link', { name: 'AI Tutor', exact: true }).click();
    await page.getByText('Voice settings', { exact: true }).click();
    const enabled = page.getByRole('checkbox', { name: 'Enable voice explanations' });
    await enabled.uncheck();
    await expect(page.getByRole('region', { name: 'Voice explanation' })).toHaveCount(0);
    await expect(page.getByText(english.replace(/\.$/, ' [1].'), { exact: false })).toBeVisible();
    await enabled.check();
    await page.getByText('Voice settings', { exact: true }).click();
    await page.getByRole('button', { name: 'New chat' }).click();
    await page.getByRole('textbox', { name: 'Tutor question' }).fill('What is a token?');
    await page.getByRole('button', { name: 'Send', exact: true }).click();
    const replyPlayer = page.getByRole('region', { name: 'Voice explanation' });
    await expect(replyPlayer.getByLabel('Playback speed')).toHaveValue('1.25');
    await replyPlayer.getByRole('button', { name: 'Play', exact: true }).click();
    expect(await page.evaluate(() => window.tutorSpeechMock.calls.at(-1)?.text)).toBe('A token is a unit of text.');
    await page.getByRole('button', { name: 'Open navigation', exact: true }).click();
    const beforeLogout = await page.evaluate(() => window.tutorSpeechMock.events.length);
    await page.getByRole('button', { name: 'Sign out', exact: true }).click();
    await expect(page).toHaveURL(/\/$/);
    await expect.poll(() => page.evaluate(() => window.tutorSpeechMock.events.length)).toBe(beforeLogout + 1);
    expect(errors).toEqual([]);
  } finally {
    await db.user.deleteMany({ where: { email } });
    await db.$disconnect();
  }
});

test('teacher voices preview, retry, play mixed segments in order and release audio on navigation', async ({ page }) => {
  test.setTimeout(60_000);
  const db = new PrismaClient({ adapter: new PrismaPg({ connectionString: process.env.DATABASE_URL }) });
  const email = 'teacher-voice-' + randomBytes(8).toString('hex') + '@example.invalid';
  const requests: TeacherVoiceRequest[] = [];
  let networkFailure = false;
  await page.addInitScript(() => {
    class Media {
      currentTime = 0;
      duration = 4;
      paused = true;
      playbackRate = 1;
      src = '';
      onplaying?: () => void;
      onended?: () => void;
      constructor() { current = this; }
      async play() { this.paused = false; events.push('play'); this.onplaying?.(); }
      pause() { this.paused = true; events.push('pause'); }
      removeAttribute() { this.src = ''; }
      load() { events.push('release'); }
    }
    let current: Media | undefined;
    const events: string[] = [];
    window.Audio = Media as unknown as typeof Audio;
    window.teacherAudioMock = {
      events, speed: () => current?.playbackRate,
      finish: () => { if (current) { current.currentTime = current.duration; current.onended?.(); } },
    };
  });
  await page.route('**/api/learning/courses', route => route.fulfill({ json: [{ id: 'teacher-course', title: 'Teacher course', modules: [], enrollment: {}, published: true }] }));
  await page.route('**/api/tutor/threads?*', route => route.fulfill({ json: [{
    id: 'teacher-thread', title: 'Teacher thread', language: 'te', updatedAt: new Date().toISOString(),
    messages: [{
      id: 'teacher-answer', role: 'assistant', language: 'te', text: 'ఉదాహరణకు, a language model predicts tokens. డేటా ముఖ్యం.',
      citations: [{ source: 'Instructor notes', kind: 'teaching_file' }],
    }],
  }] }));
  await page.route('**/api/tutor/voice', route => {
    if (route.request().method() === 'GET') return route.fulfill({ json: { configured: true, provider: 'Sarvam AI', model: 'bulbul:v4-flash', voices: teacherVoices } });
    requests.push(route.request().postDataJSON());
    if (networkFailure) return route.abort('failed');
    return route.fulfill({ contentType: 'audio/mpeg', body: Buffer.from([0xff, 0xf3, 0xc4, 0xc4, 0]) });
  });

  try {
    await page.goto('/register');
    await page.getByLabel('Full name').fill('Teacher Voice Learner');
    await page.getByLabel('Email address').fill(email);
    await page.getByLabel('Password', { exact: true }).fill(randomBytes(4).toString('hex'));
    await page.getByRole('button', { name: 'Create account' }).click();
    await expect(page).toHaveURL(/\/app$/);
    await page.getByRole('link', { name: 'AI Tutor', exact: true }).click();
    const voice = page.getByRole('region', { name: 'Voice explanation' });
    expect(requests).toHaveLength(0);
    await page.getByText('Voice settings', { exact: true }).click();
    await page.getByRole('combobox', { name: 'Voice source' }).selectOption('teacher');
    await expect(voice).toContainText('Telugu Male · Tarun');
    const voiceSelect = page.getByRole('combobox', { name: 'Teacher voice' });
    await voiceSelect.selectOption('simran_en_edtech');
    await page.getByRole('button', { name: 'Preview voice' }).click();
    await expect(page.getByRole('button', { name: 'Stop preview' })).toBeVisible();
    await expect.poll(() => requests[0]).toEqual({ kind: 'preview', voiceId: 'simran_en_edtech' });
    await page.getByRole('button', { name: 'Stop preview' }).click();
    await page.getByRole('combobox', { name: 'Voice language' }).selectOption('te');
    await voiceSelect.selectOption('kavitha_te_narration');
    await page.getByText('Voice settings', { exact: true }).click();
    await expect(voice).toContainText('Telugu Female · Kavitha');
    await expect(page.getByText('Instructor notes', { exact: true })).toBeVisible();

    networkFailure = true;
    await voice.getByRole('button', { name: 'Play', exact: true }).click();
    await expect(voice.getByRole('button', { name: 'Retry' })).toBeVisible();
    networkFailure = false;
    await voice.getByRole('button', { name: 'Retry' }).click();
    await expect(voice.getByRole('button', { name: 'Pause' })).toBeVisible();
    expect(requests[2]).toMatchObject({ text: 'ఉదాహరణకు,', language: 'te-IN', voiceId: 'kavitha_te_narration' });
    await voice.getByRole('button', { name: 'Pause' }).click();
    await expect(voice.getByRole('button', { name: 'Resume' })).toBeVisible();
    await voice.getByLabel('Playback speed').selectOption('1.5');
    expect(await page.evaluate(() => window.teacherAudioMock.speed())).toBe(1.5);
    await voice.getByRole('button', { name: 'Resume' }).click();
    await page.evaluate(() => window.teacherAudioMock.finish());
    await expect.poll(() => requests[3]).toMatchObject({ text: 'a language model predicts tokens.', language: 'en-IN', voiceId: 'simran_en_edtech' });
    await expect(voice.getByRole('button', { name: 'Pause' })).toBeVisible();
    await page.setViewportSize({ width: 360, height: 800 });
    await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(360);
    await page.getByRole('button', { name: 'Open navigation', exact: true }).click();
    await page.getByRole('link', { name: 'Overview', exact: true }).click();
    await expect.poll(() => page.evaluate(() => window.teacherAudioMock.events.at(-1))).toBe('release');
  } finally {
    await db.user.deleteMany({ where: { email } });
    await db.$disconnect();
  }
});
