import { useCallback, useEffect, useRef, useState } from 'react';
import { teacherSegmentLimit, type TeacherVoice, type TeacherVoiceStatus } from '../shared/tutor-voice';
import { useData } from './api';
import { useTutorCloudVoice } from './tutor-cloud-voice';

export type SpeechLanguage = 'en' | 'te';
export const speechRates = [.75, 1, 1.25, 1.5, 2] as const;
export type SpeechRate = typeof speechRates[number];

const preferenceKey = 'one-tutor-voice';
type Preferences = {
  enabled: boolean; rate: SpeechRate; voices: Partial<Record<SpeechLanguage, string>>;
  source: 'teacher' | 'browser'; teacher: Partial<Record<SpeechLanguage, TeacherVoice['id']>>;
};
const defaults: Preferences = { enabled: true, rate: 1, voices: {}, source: 'browser', teacher: {} };

function readPreferences(): Preferences {
  try {
    const saved = JSON.parse(localStorage.getItem(preferenceKey) ?? '{}');
    return {
      enabled: saved.enabled !== false,
      rate: speechRates.includes(saved.rate) ? saved.rate : 1,
      voices: { en: typeof saved.voices?.en === 'string' ? saved.voices.en : undefined, te: typeof saved.voices?.te === 'string' ? saved.voices.te : undefined },
      source: saved.source === 'teacher' && saved.teacherOptIn === true ? 'teacher' : 'browser',
      teacher: saved.teacher && typeof saved.teacher === 'object' ? saved.teacher : {},
    };
  } catch {
    return defaults;
  }
}

export function speechLanguage(text: string, requested: SpeechLanguage): SpeechLanguage | null {
  const words = text.match(/\p{Letter}/gu) ?? [];
  const telugu = words.filter(letter => /\p{Script=Telugu}/u.test(letter)).length;
  const latin = words.filter(letter => /\p{Script=Latin}/u.test(letter)).length;
  if (!words.length) return requested;
  if (telugu + latin < words.length / 2) return null;
  if (telugu === 0) return 'en';
  if (latin === 0) return 'te';
  return telugu >= latin / 3 ? 'te' : 'en';
}

const blockElements = /^(P|LI|H[1-6]|DIV|BLOCKQUOTE|TR|BR)$/;
const sourceHeading = /^(?:sources?|references?|citations?|మూలాలు|సూచనలు)\s*:?$/iu;

export function readExplanation(element: HTMLElement) {
  const copy = element.cloneNode(true) as HTMLElement;
  copy.querySelectorAll('pre,.code-card,button,[hidden],[aria-hidden="true"],annotation').forEach(node => node.remove());
  for (const heading of copy.querySelectorAll('h1,h2,h3,h4,h5,h6,p')) {
    if (!sourceHeading.test(heading.textContent?.trim() ?? '')) continue;
    if (heading.tagName === 'P') {
      if (heading.nextElementSibling?.matches('ul,ol')) heading.nextElementSibling.remove();
      heading.remove();
      continue;
    }
    let next = heading.nextElementSibling;
    while (next && !/^H[1-6]$/.test(next.tagName)) {
      const following = next.nextElementSibling;
      next.remove();
      next = following;
    }
    heading.remove();
  }
  for (const paragraph of copy.querySelectorAll('p')) {
    const text = paragraph.textContent?.trim() ?? '';
    if (!text.startsWith('{') && !text.startsWith('[')) continue;
    try {
      if (typeof JSON.parse(text) === 'object') paragraph.remove();
    } catch {}
  }
  // Add spoken boundaries without mutating the visible response.
  for (const node of copy.querySelectorAll('*')) {
    if (blockElements.test(node.tagName)) node.after('\n');
    if (/^(TD|TH|mi|mo|mn|mtext)$/.test(node.tagName)) node.after(' ');
  }
  return (copy.textContent ?? '')
    .replace(/(?:https?:\/\/|www\.)[^\s<>()]+/giu, url => url.match(/[.!?,;:]+$/u)?.[0] ?? '')
    .replace(/(?<=[\p{Letter}\p{Number})])\s*\[\s*\d+(?:\s*[,–-]\s*\d+)*\s*\](?=[\s.,;!?]|$)/gu, '')
    .split('\n')
    .map(line => line.replace(/\s+/gu, ' ').trim())
    .filter(line => /[\p{Letter}\p{Number}]/u.test(line))
    .join('\n');
}

export function speechChunks(text: string, language: SpeechLanguage, limit = 175) {
  const chunks: string[] = [];
  const segmenter = typeof Intl.Segmenter === 'function' ? new Intl.Segmenter(language, { granularity: 'sentence' }) : null;
  for (const paragraph of text.split(/\n+/u)) {
    const sentences = segmenter
      ? Array.from(segmenter.segment(paragraph), item => item.segment)
      : paragraph.split(/(?<=[.!?।])\s+/u);
    for (const sentence of sentences) {
      let remaining = sentence.trim();
      while (remaining.length > limit) {
        const words = remaining.slice(0, limit + 1);
        const clause = Array.from(words.matchAll(/[,;:،]\s/gu)).at(-1)?.index;
        const word = words.lastIndexOf(' ');
        const cut = clause != null && clause >= limit / 2 ? clause + 1 : word > 0 ? word : limit;
        chunks.push(remaining.slice(0, cut));
        remaining = remaining.slice(cut).trimStart();
      }
      if (remaining) chunks.push(remaining);
    }
  }
  return chunks;
}

const latinWord = "\\p{Script=Latin}[\\p{Script=Latin}\\p{Number}'’–-]*";
const englishPhrase = new RegExp(`(?:${latinWord}\\s+){2,}${latinWord}[,.!?;:]?`, 'gu');

export function teacherSegments(text: string, language: SpeechLanguage) {
  return speechChunks(text, language, teacherSegmentLimit).flatMap(sentence => {
    if (!/\p{Script=Telugu}/u.test(sentence)) return [{ text: sentence, language: speechLanguage(sentence, language) ?? language }];

    const parts: { text: string; language: SpeechLanguage }[] = [];
    let position = 0;
    for (const match of sentence.matchAll(englishPhrase)) {
      const prefix = sentence.slice(position, match.index).trim();
      if (/[\p{Letter}\p{Number}]/u.test(prefix)) parts.push({ text: prefix, language: 'te' });
      parts.push({ text: match[0], language: 'en' });
      position = match.index + match[0].length;
    }
    const suffix = sentence.slice(position).trim();
    if (suffix && parts.length && !/[\p{Letter}\p{Number}]/u.test(suffix)) parts[parts.length - 1].text += suffix;
    else if (suffix) parts.push({ text: suffix, language: 'te' });
    return parts;
  });
}

export type Playback = {
  id: string;
  phase: 'starting' | 'playing' | 'paused' | 'finished' | 'error';
  percent: number;
  elapsed: number | null;
  error?: string;
};

type Session = {
  id: string;
  speech: SpeechSynthesis;
  chunks: { text: string; voice: SpeechSynthesisVoice }[];
  total: number;
  chunk: number;
  spoken: number;
  position: number;
  elapsed: number;
  reportedTime: boolean;
  paused: boolean;
  utterance?: SpeechSynthesisUtterance;
};

// Speech synthesis has one queue per tab. Only its current owner can cancel it.
let stopCurrent: (() => void) | undefined;

export function useTutorSpeech(scope: string) {
  const [preferences, setPreferences] = useState(readPreferences);
  const [voices, setVoices] = useState<SpeechSynthesisVoice[]>([]);
  const [playback, setPlayback] = useState<Playback | null>(null);
  const catalog = useData<TeacherVoiceStatus>('/tutor/voice');
  const teacherVoices = catalog.data?.voices ?? [];
  const supported = typeof window !== 'undefined' && !!window.speechSynthesis && typeof window.SpeechSynthesisUtterance === 'function';
  const teacherAvailable = Boolean(catalog.data?.configured && typeof Audio === 'function'
    && teacherVoices.some(voice => voice.language === 'en-IN')
    && teacherVoices.some(voice => voice.language === 'te-IN'));
  const useTeacher = teacherAvailable && preferences.source === 'teacher';
  const cloud = useTutorCloudVoice(scope, preferences.rate);
  const session = useRef<Session>();
  const rate = useRef(preferences.rate);

  const cancel = useCallback(() => {
    const current = session.current;
    if (!current) return;
    session.current = undefined;
    if (stopCurrent === stop) stopCurrent = undefined;
    current.speech.cancel();
  }, []);
  const stop = useCallback(() => {
    cancel();
    setPlayback(null);
  }, [cancel]);
  const stopCloud = cloud.stop;

  useEffect(() => {
    stop();
    stopCloud();
  }, [useTeacher, stop, stopCloud]);

  useEffect(() => {
    if (!supported) return;
    const synth = window.speechSynthesis;
    const refresh = () => setVoices(synth.getVoices());
    refresh();
    synth.addEventListener('voiceschanged', refresh);
    return () => synth.removeEventListener('voiceschanged', refresh);
  }, [supported]);

  useEffect(() => {
    setPlayback(null);
    window.addEventListener('pagehide', stop);
    return () => {
      window.removeEventListener('pagehide', stop);
      cancel();
    };
  }, [scope, stop, cancel]);

  useEffect(() => {
    try { localStorage.setItem(preferenceKey, JSON.stringify({ ...preferences, teacherOptIn: preferences.source === 'teacher' })); } catch {}
  }, [preferences]);

  function matchingVoices(language: SpeechLanguage, candidates = voices) {
    return candidates.filter(voice => voice.lang.toLowerCase().split(/[-_]/)[0] === language);
  }

  function updateSpeed(value: SpeechRate) {
    rate.current = value;
    cloud.setRate(value);
    setPreferences(previous => ({ ...previous, rate: value }));
  }

  function selectVoice(language: SpeechLanguage, uri: string) {
    setPreferences(previous => ({ ...previous, voices: { ...previous.voices, [language]: uri } }));
  }

  function enable(enabled: boolean) {
    if (!enabled) stopAll();
    setPreferences(previous => ({ ...previous, enabled }));
  }

  function report(current: Session, phase: Playback['phase'], error?: string) {
    setPlayback({
      id: current.id, phase, error,
      percent: Math.floor(100 * (current.spoken + current.position) / current.total),
      elapsed: current.reportedTime ? current.elapsed : null,
    });
  }

  function speak(current: Session) {
    const { text, voice } = current.chunks[current.chunk];
    const offset = current.position;
    const utterance = new SpeechSynthesisUtterance(text.slice(offset));
    utterance.lang = voice.lang;
    utterance.voice = voice;
    utterance.rate = rate.current;
    current.utterance = utterance;
    const baseTime = current.elapsed;
    const isCurrent = () => session.current === current && current.utterance === utterance;
    const updateTime = (seconds: number) => {
      if (Number.isFinite(seconds) && seconds > 0) {
        current.reportedTime = true;
        current.elapsed = Math.max(current.elapsed, baseTime + seconds);
      }
    };
    const fail = (code: string) => {
      if (!isCurrent()) return;
      if (current.paused && (code === 'canceled' || code === 'interrupted')) {
        current.utterance = undefined;
        return;
      }
      cancel();
      report(current, 'error', code === 'voice-unavailable' || code === 'language-unavailable'
        ? 'The selected voice is unavailable. Choose another voice in this language or try again.'
        : 'Voice playback stopped. Try Play again.');
    };
    utterance.onstart = () => { if (isCurrent() && !current.paused) report(current, 'playing'); };
    utterance.onpause = event => {
      if (!isCurrent() || !current.paused) return;
      updateTime(event.elapsedTime);
      report(current, 'paused');
    };
    utterance.onboundary = event => {
      if (!isCurrent()) return;
      current.position = Math.max(current.position, Math.min(text.length - 1, offset + event.charIndex));
      updateTime(event.elapsedTime);
      report(current, current.paused ? 'paused' : 'playing');
    };
    utterance.onend = event => {
      if (!isCurrent()) return;
      updateTime(event.elapsedTime);
      current.utterance = undefined;
      if (current.paused) return;
      current.spoken += text.length;
      current.position = 0;
      current.chunk++;
      if (current.chunk < current.chunks.length) {
        report(current, 'playing');
        speak(current);
      } else {
        session.current = undefined;
        if (stopCurrent === stop) stopCurrent = undefined;
        report(current, 'finished');
      }
    };
    utterance.onerror = event => fail(event.error);
    try {
      if (current.speech.paused) current.speech.resume();
      current.speech.speak(utterance);
    } catch {
      fail('synthesis-failed');
    }
  }

  function play(id: string, text: string, language: SpeechLanguage) {
    if (!preferences.enabled) return;
    if (useTeacher) {
      stopCurrent?.();
      stop();
      cloud.read(id, teacherSegments(text, language), teacherVoiceFor);
      return;
    }
    if (!supported) return;
    cloud.stop();
    const synth = window.speechSynthesis;
    const available = synth.getVoices();
    setVoices(available);
    const voiceFor = (locale: SpeechLanguage) => {
      const compatible = matchingVoices(locale, available);
      return compatible.find(voice => voice.voiceURI === preferences.voices[locale])
        ?? compatible.find(voice => voice.lang.toLowerCase() === locale + '-in')
        ?? compatible.find(voice => voice.default) ?? compatible[0];
    };
    const primary = voiceFor(language);
    const mixed = /\p{Script=Telugu}/u.test(text) && !!voiceFor('te') && !!voiceFor('en');
    const segments = mixed ? teacherSegments(text, language) : [{ text, language }];
    const chunks = segments.flatMap(segment => {
      const voice = voiceFor(segment.language) ?? primary;
      return voice ? speechChunks(segment.text, segment.language).map(text => ({ text, voice })) : [];
    });
    if (!chunks.length) return;
    stopCurrent?.();
    const current: Session = {
      id, speech: synth, chunks, total: chunks.reduce((total, chunk) => total + chunk.text.length, 0),
      chunk: 0, spoken: 0, position: 0, elapsed: 0, reportedTime: false, paused: false,
    };
    session.current = current;
    stopCurrent = stop;
    report(current, 'starting');
    speak(current);
  }

  function pause() {
    const current = session.current;
    if (!current) return;
    current.paused = true;
    current.speech.pause();
    if (session.current === current) report(current, 'paused');
  }

  function resume() {
    const current = session.current;
    if (!current || !current.paused) return;
    current.paused = false;
    report(current, 'playing');
    if (current.utterance) current.speech.resume();
    else speak(current);
  }

  function teacherVoiceFor(language: SpeechLanguage) {
    const candidates = teacherVoices.filter(voice => voice.language === language + '-IN');
    return candidates.find(voice => voice.id === preferences.teacher[language]) ?? candidates[0];
  }

  function setTeacherVoice(language: SpeechLanguage, id: TeacherVoice['id']) {
    stopAll();
    setPreferences(previous => ({ ...previous, teacher: { ...previous.teacher, [language]: id } }));
  }

  function preview(voice: TeacherVoice) {
    stopCurrent?.();
    stop();
    cloud.preview(voice);
  }

  function stopAll() {
    stop();
    cloud.stop();
  }

  function selectSource(source: Preferences['source']) {
    stopAll();
    setPreferences(previous => ({ ...previous, source }));
  }

  return {
    preferences, supported: supported || useTeacher, browserSupported: supported,
    voices, playback: cloud.playback ?? playback, teacherAvailable, teacherVoices, useTeacher,
    teacherVoiceFor, preview, setTeacherVoice, selectSource,
    matchingVoices, updateSpeed, selectVoice, enable, play,
    pause: cloud.playback ? cloud.pause : pause, resume: cloud.playback ? cloud.resume : resume, stop: stopAll,
  };
}

export type TutorSpeech = ReturnType<typeof useTutorSpeech>;
