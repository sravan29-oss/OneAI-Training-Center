import { useCallback, useEffect, useRef, useState } from 'react';
import type { TeacherVoice, TeacherVoiceRequest } from '../shared/tutor-voice';
import { authenticatedBlob } from './api';
import type { Playback, SpeechLanguage, SpeechRate } from './tutor-speech';

type Clip = { request: TeacherVoiceRequest; weight: number };
type Session = {
  id: string;
  audio: HTMLAudioElement;
  abort: AbortController;
  clips: Clip[];
  clipIndex: number;
  total: number;
  finishedWeight: number;
  elapsed: number;
  URL?: string;
};

export function useTutorCloudVoice(scope: string, rate: SpeechRate) {
  const [playback, setPlayback] = useState<Playback | null>(null);
  const session = useRef<Session>();

  const release = useCallback(() => {
    const current = session.current;
    if (!current) return;
    session.current = undefined;
    current.abort.abort();
    current.audio.pause();
    current.audio.removeAttribute('src');
    current.audio.load();
    if (current.URL) URL.revokeObjectURL(current.URL);
  }, []);
  const stop = useCallback(() => {
    release();
    setPlayback(null);
  }, [release]);

  useEffect(() => {
    setPlayback(null);
    window.addEventListener('pagehide', stop);
    return () => {
      window.removeEventListener('pagehide', stop);
      release();
    };
  }, [scope, release, stop]);

  function setRate(value: SpeechRate) {
    if (session.current) session.current.audio.playbackRate = value;
  }

  function report(current: Session, phase: Playback['phase'], error?: string) {
    const { currentTime, duration } = current.audio;
    const progress = phase !== 'starting' && Number.isFinite(duration) && duration > 0 ? Math.min(currentTime / duration, 1) : 0;
    const weight = current.clips[current.clipIndex]?.weight ?? 0;
    setPlayback({
      id: current.id, phase, error,
      percent: Math.floor(100 * (current.finishedWeight + progress * weight) / current.total),
      elapsed: current.elapsed + (phase === 'starting' || phase === 'finished' ? 0 : currentTime),
    });
  }

  async function tryPlay(current: Session) {
    try {
      await current.audio.play();
    } catch (error) {
      if (session.current !== current) return;
      if (error instanceof DOMException && error.name === 'NotAllowedError') {
        report(current, 'paused', 'Tap Resume to allow audio playback.');
      } else {
        release();
        report(current, 'error', 'Teacher voice audio could not play. Try again or use your browser voice.');
      }
    }
  }

  async function loadClip(current: Session) {
    report(current, 'starting');
    const clip = current.clips[current.clipIndex];
    try {
      const blob = await authenticatedBlob('/tutor/voice', {
        method: 'POST', body: JSON.stringify(clip.request), signal: current.abort.signal,
      });
      if (session.current !== current) return;
      const speed = current.audio.playbackRate;
      if (current.URL) URL.revokeObjectURL(current.URL);
      current.URL = URL.createObjectURL(blob);
      current.audio.src = current.URL;
      current.audio.playbackRate = speed;
      await tryPlay(current);
    } catch (error) {
      if (session.current !== current) return;
      release();
      report(current, 'error', error instanceof Error ? error.message : 'Teacher voice could not load. Try again.');
    }
  }

  function play(id: string, clips: Clip[]) {
    if (!clips.length) return;
    stop();
    const audio = new Audio();
    audio.playbackRate = rate;
    const current: Session = {
      id, audio, clips, abort: new AbortController(), clipIndex: 0,
      total: clips.reduce((sum, clip) => sum + clip.weight, 0), finishedWeight: 0, elapsed: 0,
    };
    session.current = current;
    audio.onplaying = () => { if (session.current === current) report(current, 'playing'); };
    audio.onwaiting = () => { if (session.current === current && !audio.paused) report(current, 'starting'); };
    audio.ontimeupdate = () => { if (session.current === current && !audio.paused) report(current, 'playing'); };
    audio.onended = () => {
      if (session.current !== current) return;
      current.elapsed += audio.currentTime;
      current.finishedWeight += clips[current.clipIndex].weight;
      current.clipIndex++;
      if (current.clipIndex === clips.length) {
        release();
        report(current, 'finished');
      } else {
        void loadClip(current);
      }
    };
    audio.onerror = () => {
      if (session.current !== current) return;
      release();
      report(current, 'error', 'Teacher voice audio could not play. Try again or use your browser voice.');
    };
    void loadClip(current);
  }

  function read(id: string, segments: { text: string; language: SpeechLanguage }[], voiceFor: (language: SpeechLanguage) => TeacherVoice) {
    play(id, segments.map(segment => {
      const voice = voiceFor(segment.language);
      return {
        request: { kind: 'explanation', voiceId: voice.id, text: segment.text, language: voice.language },
        weight: segment.text.length,
      };
    }));
  }

  function preview(voice: TeacherVoice) {
    play('preview:' + voice.id, [{ request: { kind: 'preview', voiceId: voice.id }, weight: 1 }]);
  }

  function pause() {
    const current = session.current;
    if (!current?.URL) return;
    current.audio.pause();
    report(current, 'paused');
  }

  function resume() {
    if (session.current?.URL) void tryPlay(session.current);
  }

  return { playback, read, preview, pause, resume, stop, setRate };
}
