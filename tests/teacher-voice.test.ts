import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { once } from 'node:events';
import test from 'node:test';
import 'dotenv/config';
import jwt from 'jsonwebtoken';
import { teacherPreviews, teacherVoices } from '../shared/tutor-voice.js';

test('teacher voice API enforces role and budget, keeps the credential server-side, and caches audio', { skip: !process.env.TEST_DATABASE_URL }, async t => {
  process.env.NODE_ENV = 'test';
  process.env.DATABASE_URL = process.env.TEST_DATABASE_URL;
  const secret = randomBytes(48).toString('hex');
  process.env.JWT_SECRET = secret;
  delete process.env.SARVAM_API_KEY;
  process.env.SARVAM_TTS_USER_DAILY_CHAR_LIMIT = '1000';
  process.env.SARVAM_TTS_DAILY_CHAR_LIMIT = '2000';
  const { app } = await import('../server/index.js');
  const { db } = await import('../server/core.js');
  const server = app.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const address = server.address();
  assert.ok(address && typeof address !== 'string');
  const root = 'http://127.0.0.1:' + address.port + '/api/tutor/voice';
  const prefix = 'teacher-voice-' + randomBytes(8).toString('hex');
  const usageDay = new Date(Date.now() + 330 * 60_000).toISOString().slice(0, 10);
  const dailyKey = 'tutorVoiceUsage:' + usageDay;
  const before = await db.setting.findUnique({ where: { key: dailyKey } });
  const fetchOriginal = globalThis.fetch;
  const userIds: string[] = [];
  t.after(async () => {
    globalThis.fetch = fetchOriginal;
    server.close();
    await db.setting.deleteMany({ where: { key: { in: userIds.map(id => dailyKey + ':' + id) } } });
    if (before) await db.setting.update({ where: { key: dailyKey }, data: { value: before.value } });
    else await db.setting.deleteMany({ where: { key: dailyKey } });
    await db.user.deleteMany({ where: { email: { startsWith: prefix } } });
    await db.$disconnect();
  });
  async function identity(roleName: 'STUDENT' | 'ADMIN' | 'FACULTY') {
    const user = await db.user.create({ data: {
      name: 'Voice Test', email: prefix + '-' + roleName + '@example.invalid', passwordHash: 'unused', roleName,
    } });
    userIds.push(user.id);
    return jwt.sign({}, secret, { subject: user.id, issuer: 'one-ai', audience: 'one-ai-web', expiresIn: '5m' });
  }
  const student = await identity('STUDENT');
  const admin = await identity('ADMIN');
  const faculty = await identity('FACULTY');
  const request = (path = '', token = '', body?: object) => fetchOriginal(root + path, {
    method: body ? 'POST' : 'GET',
    headers: { 'content-type': 'application/json', ...(token ? { Authorization: 'Bearer ' + token } : {}) },
    body: body ? JSON.stringify(body) : undefined,
  });
  const english = teacherVoices[0];
  const preview = { kind: 'preview', voiceId: english.id };
  assert.equal((await request()).status, 401);
  assert.equal((await request('', faculty, preview)).status, 403);
  assert.equal((await request('/usage', student)).status, 403);
  assert.equal((await request('', student, preview)).status, 503);
  assert.deepEqual((await (await request('', student)).json()).voices, []);
  process.env.SARVAM_API_KEY = 'fixture-private-key';
  assert.equal((await request('', student, preview)).status, 503);
  process.env.SARVAM_TTS_ENABLED = 'true';

  let providerStatus = 200;
  let failNetwork = false;
  const posted: Record<string, unknown>[] = [];
  const audio = Buffer.from([0xff, 0xf3, 0xc4, 0xc4, 0x00]);
  globalThis.fetch = async (url, init) => {
    assert.equal(String(url), 'https://api.sarvam.ai/text-to-speech');
    assert.equal(new Headers(init?.headers).get('api-subscription-key'), 'fixture-private-key');
    posted.push(JSON.parse(String(init?.body)));
    if (failNetwork) throw Error('fixture connection timeout');
    return Response.json(providerStatus === 200 ? { audios: [audio.toString('base64')] } : { error: 'private provider error' }, { status: providerStatus });
  };
  assert.equal((await (await request('', student)).json()).voices.length, 4);
  assert.equal((await request('', student, { kind: 'explanation', voiceId: english.id, language: 'te-IN', text: 'Wrong language' })).status, 400);
  assert.equal((await request('', student, { kind: 'explanation', voiceId: english.id, language: 'en-IN', text: 'a'.repeat(601) })).status, 400);
  assert.equal(posted.length, 0);
  const both = await Promise.all([request('', student, preview), request('', student, preview)]);
  for (const res of both) {
    assert.equal(res.status, 200);
    assert.equal(res.headers.get('content-type'), 'audio/mpeg');
    assert.equal(res.headers.get('cache-control'), 'private, no-store');
    assert.deepEqual(Buffer.from(await res.arrayBuffer()), audio);
  }
  assert.equal(posted.length, 1);
  assert.deepEqual(posted[0], {
    text: teacherPreviews['en-IN'], model: 'bulbul:v4-flash', language_code: 'en-IN', speaker: english.id,
    pace: 0.95, speech_sample_rate: 24000, output_audio_codec: 'mp3', enable_preprocessing: true,
  });
  const usage = await (await request('/usage', admin)).json();
  assert.equal(usage.characters, Number(before?.value ?? 0) + Array.from(teacherPreviews['en-IN']).length);
  const explanation = { kind: 'explanation', voiceId: teacherVoices[2].id, language: 'te-IN', text: 'కృత్రిమ మేధస్సు ఎలా పనిచేస్తుంది?' };
  for (const [providerCode, expectedCode, message] of [[401, 503, /credentials/], [402, 402, /credits/], [429, 429, /busy/]] as const) {
    providerStatus = providerCode;
    const res = await request('', student, explanation);
    assert.equal(res.status, expectedCode);
    const result = await res.text();
    assert.match(result, message);
    assert.doesNotMatch(result, /fixture-private-key|private provider error/);
  }
  failNetwork = true;
  assert.equal((await request('', student, explanation)).status, 503);
  failNetwork = false;
  providerStatus = 200;
  assert.equal((await request('', student, explanation)).status, 200);
  process.env.SARVAM_TTS_USER_DAILY_CHAR_LIMIT = '1';
  const calls = posted.length;
  assert.equal((await request('', student, explanation)).status, 200);
  const limited = await request('', student, { ...explanation, text: 'తెలుగు' });
  assert.equal(limited.status, 429);
  assert.match(await limited.text(), /daily teacher voice limit/);
  assert.equal(posted.length, calls);
});
