import { createHash } from 'node:crypto';
import { Router } from 'express';
import rateLimit from 'express-rate-limit';
import { z } from 'zod';
import { actor, db, ensure, HttpError, roles, route, serializable } from './core.js';
import {
  teacherPreviews, teacherSegmentLimit, teacherVoices,
  type TeacherVoice, type TeacherVoiceStatus, type TeacherVoiceUsage,
} from '../shared/tutor-voice.js';

interface VoiceProvider {
  name: string;
  model: string;
  configured(): boolean;
  generate(voice: TeacherVoice, text: string): Promise<Buffer>;
}

const pace = 0.95;
const sarvam: VoiceProvider = {
  name: 'Sarvam AI',
  model: 'bulbul:v4-flash',
  configured: () => process.env.SARVAM_TTS_ENABLED === 'true' && Boolean(process.env.SARVAM_API_KEY?.trim()),
  async generate(voice, text) {
    const key = process.env.SARVAM_API_KEY?.trim();
    ensure(key, 503, 'Teacher voice is not configured. Use your browser voice or read the explanation.');
    let response: Response;
    try {
      response = await fetch('https://api.sarvam.ai/text-to-speech', {
        method: 'POST',
        signal: AbortSignal.timeout(18_000),
        headers: { 'content-type': 'application/json', 'api-subscription-key': key },
        body: JSON.stringify({
          text, model: sarvam.model, language_code: voice.language, speaker: voice.id,
          pace, speech_sample_rate: 24000, output_audio_codec: 'mp3', enable_preprocessing: true,
        }),
      });
    } catch {
      throw new HttpError(503, 'Teacher voice could not connect in time. Try again or use your browser voice.');
    }
    if (response.status === 402) throw new HttpError(402, 'Teacher voice credits are exhausted. Use your browser voice or read the explanation.');
    if (response.status === 429) throw new HttpError(429, 'Teacher voice is busy. Try again shortly.');
    if (response.status === 401 || response.status === 403) throw new HttpError(503, 'Teacher voice credentials need administrator attention. Use your browser voice or read the explanation.');
    ensure(response.ok, 502, 'Teacher voice could not create audio. Try again or use your browser voice.');

    const body = await response.json().catch(() => null) as { audios?: string[] } | null;
    const encoded = body?.audios?.[0];
    ensure(typeof encoded === 'string' && encoded.length > 0 && encoded.length <= 2_800_000 && /^[A-Za-z0-9+/]+={0,2}$/.test(encoded),
      502, 'Teacher voice returned invalid audio. Try again.');
    const audio = Buffer.from(encoded, 'base64');
    ensure(audio.length > 3 && (audio.toString('ascii', 0, 3) === 'ID3' || (audio[0] === 0xff && (audio[1] & 0xe0) === 0xe0)),
      502, 'Teacher voice returned invalid MP3 audio. Try again.');
    return audio;
  },
};

const provider: VoiceProvider = sarvam;
const cacheTtl = 60 * 60_000;
const cacheLimit = 16 * 1024 * 1024;
const cache = new Map<string, { audio: Buffer; expires: number }>();
const inFlight = new Map<string, Promise<Buffer>>();
let cacheBytes = 0;

function removeCached(key: string) {
  const value = cache.get(key);
  if (value) cacheBytes -= value.audio.length;
  cache.delete(key);
}

function cacheAudio(key: string, audio: Buffer) {
  for (const [id, entry] of cache) {
    if (entry.expires <= Date.now()) removeCached(id);
  }
  while (cache.size >= 160 || cacheBytes + audio.length > cacheLimit) {
    const oldest = cache.keys().next().value;
    if (!oldest) return;
    removeCached(oldest);
  }
  cache.set(key, { audio, expires: Date.now() + cacheTtl });
  cacheBytes += audio.length;
}

function limit(name: string, fallback: number) {
  const value = Number(process.env[name]);
  return Number.isSafeInteger(value) && value > 0 ? value : fallback;
}

function usageDay() {
  // The training center's daily limits reset at midnight India Standard Time.
  return new Date(Date.now() + 330 * 60_000).toISOString().slice(0, 10);
}

function usageKeys(day: string, userId?: string) {
  const daily = 'tutorVoiceUsage:' + day;
  return { daily, user: daily + ':' + userId };
}

function limits() {
  return {
    dailyLimit: limit('SARVAM_TTS_DAILY_CHAR_LIMIT', 10_000),
    userDailyLimit: limit('SARVAM_TTS_USER_DAILY_CHAR_LIMIT', 4_000),
  };
}

async function reserveCharacters(userId: string, amount: number) {
  const { dailyLimit, userDailyLimit } = limits();
  const keys = usageKeys(usageDay(), userId);
  await serializable(async tx => {
    const rows = await tx.setting.findMany({ where: { key: { in: [keys.daily, keys.user] } } });
    const daily = Number(rows.find(row => row.key === keys.daily)?.value ?? 0) + amount;
    const user = Number(rows.find(row => row.key === keys.user)?.value ?? 0) + amount;
    ensure(user <= userDailyLimit, 429, 'You reached your daily teacher voice limit. Use your browser voice or try tomorrow.');
    ensure(daily <= dailyLimit, 429, 'The training center reached its daily teacher voice limit. Use your browser voice or try tomorrow.');
    for (const [key, count] of [[keys.daily, daily], [keys.user, user]] as const) {
      const value = String(count);
      await tx.setting.upsert({ where: { key }, create: { key, value }, update: { value } });
    }
  });
}

async function audioFor(userId: string, voice: TeacherVoice, text: string, preview: boolean) {
  ensure(provider.configured(), 503, 'Teacher voice is not configured. Use your browser voice or read the explanation.');
  const key = createHash('sha256').update(JSON.stringify([preview ? 'preview' : userId, provider.model, voice.id, pace, text])).digest('hex');
  const cached = cache.get(key);
  if (cached && cached.expires > Date.now()) return cached.audio;
  if (cached) removeCached(key);
  const pending = inFlight.get(key);
  if (pending) return pending;
  ensure(inFlight.size < 8, 429, 'Teacher voice is busy. Try again shortly.');

  const task = (async () => {
    await reserveCharacters(userId, Array.from(text).length);
    const audio = await provider.generate(voice, text);
    cacheAudio(key, audio);
    return audio;
  })().finally(() => inFlight.delete(key));
  inFlight.set(key, task);
  return task;
}

const request = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('preview'), voiceId: z.string().max(80) }).strict(),
  z.object({
    kind: z.literal('explanation'), voiceId: z.string().max(80), language: z.enum(['en-IN', 'te-IN']),
    text: z.string().trim().min(1).max(teacherSegmentLimit).refine(text => /[\p{Letter}\p{Number}]/u.test(text), 'Include text to speak'),
  }).strict(),
]);

export const tutorVoice = Router();

tutorVoice.get('/', roles('STUDENT'), route((_req, res) => {
  const configured = provider.configured();
  const status: TeacherVoiceStatus = { configured, provider: provider.name, model: provider.model, voices: configured ? [...teacherVoices] : [] };
  res.set('Cache-Control', 'private, no-store').json(status);
}));

tutorVoice.get('/usage', roles('ADMIN'), route(async (_req, res) => {
  const day = usageDay();
  const { daily } = usageKeys(day);
  const record = await db.setting.findUnique({ where: { key: daily } });
  const characters = Number(record?.value ?? 0);
  const price = Number(process.env.SARVAM_TTS_INR_PER_1000);
  const pricePerThousand = Number.isFinite(price) && price > 0 ? price : 2;
  const usage: TeacherVoiceUsage = {
    provider: provider.name, model: provider.model, configured: provider.configured(),
    day, characters, estimatedInr: characters / 1000 * pricePerThousand, pricePerThousand, ...limits(),
  };
  res.set('Cache-Control', 'private, no-store').json(usage);
}));

tutorVoice.post('/', roles('STUDENT'), rateLimit({
  windowMs: 60_000, limit: 32, keyGenerator: (_req, res) => actor(res).id,
  standardHeaders: 'draft-7', legacyHeaders: false, message: { error: 'Too many voice requests. Try again in a minute.' },
}), route(async (req, res) => {
  const input = request.parse(req.body);
  const voice = teacherVoices.find(item => item.id === input.voiceId);
  ensure(voice && (input.kind === 'preview' || input.language === voice.language), 400, 'Choose an available voice in the requested language.');
  const text = input.kind === 'preview' ? teacherPreviews[voice.language] : input.text;
  const audio = await audioFor(actor(res).id, voice, text, input.kind === 'preview');
  res.set('Cache-Control', 'private, no-store').type('audio/mpeg').send(audio);
}));
