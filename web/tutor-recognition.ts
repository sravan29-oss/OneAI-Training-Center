import { useEffect, useRef, useState } from 'react';
import type { SpeechLanguage } from './tutor-speech';

type RecognitionEvent = {
  resultIndex: number;
  results: ArrayLike<{ isFinal: boolean; 0: { transcript: string } }>;
};
type Recognizer = {
  lang: string;
  continuous: boolean;
  interimResults: boolean;
  onstart: (() => void) | null;
  onend: (() => void) | null;
  onresult: ((event: RecognitionEvent) => void) | null;
  onerror: ((event: { error: string }) => void) | null;
  start(track?: MediaStreamTrack): void;
  abort(): void;
};
type SpeechWindow = Window & {
  SpeechRecognition?: new () => Recognizer;
  webkitSpeechRecognition?: new () => Recognizer;
};
type Capture = 'conversation' | 'dictation';

const errors: Record<string, string> = {
  'not-allowed': 'Microphone access was denied. Allow it in your browser and try again, or type your question.',
  'service-not-allowed': 'Speech recognition is disabled by the browser. You can still type your question.',
  'audio-capture': 'No microphone was found. Connect a microphone or type your question.',
  network: 'Browser speech recognition could not connect. Try the microphone again or type your question.',
  'language-not-supported': 'The browser could not recognize this language. Choose another microphone language or type.',
};
function supportsMicrophoneTrack() {
  // The Web Speech audio track overload is available in desktop Chromium from version 135.
  const agent = navigator.userAgent;
  const version = /(?:Chrome|Chromium)\/(\d+)/.exec(agent)?.[1];
  return Number(version) >= 135 && !/Android/.test(agent) && !!navigator.mediaDevices?.getUserMedia;
}

const normalize = (text: string) => text.toLowerCase().replace(/[^\p{Letter}\p{Mark}\p{Number}]+/gu, ' ').trim();

export function useTutorRecognition({
  onQuestion, onDictation, onInterrupt, speakerText,
}: {
  onQuestion: (text: string) => void;
  onDictation: (text: string) => void;
  onInterrupt: () => void;
  speakerText: string;
}) {
  const root = window as SpeechWindow;
  const SpeechRecognition = root.SpeechRecognition ?? root.webkitSpeechRecognition;
  const [status, setStatus] = useState<'off' | 'starting' | 'listening'>('off');
  const [interim, setInterim] = useState('');
  const [error, setError] = useState('');
  const [mode, setMode] = useState<Capture | null>(null);
  const session = useRef<{
    recognition: Recognizer; microphone?: MediaStream; restart?: number; send?: number; transcript: string; interrupted: boolean;
  } | null>(null);
  const handlers = useRef({ onQuestion, onDictation, onInterrupt, speakerText });
  handlers.current = { onQuestion, onDictation, onInterrupt, speakerText };

  function release() {
    const current = session.current;
    if (!current) return;
    session.current = null;
    clearTimeout(current.restart);
    clearTimeout(current.send);
    current.recognition.onend = null;
    current.recognition.onresult = null;
    current.recognition.onerror = null;
    current.recognition.onstart = null;
    current.recognition.abort();
    current.microphone?.getTracks().forEach(track => track.stop());
  }

  function stop() {
    release();
    setStatus('off');
    setInterim('');
    setMode(null);
  }

  useEffect(() => {
    const hide = () => stop();
    window.addEventListener('pagehide', hide);
    return () => {
      window.removeEventListener('pagehide', hide);
      release();
    };
  }, []);

  function start(nextMode: Capture, language: SpeechLanguage) {
    stop();
    setError('');
    if (!SpeechRecognition || !window.isSecureContext) {
      setError('Microphone transcription is unavailable here. Use a supported browser over HTTPS or type your question.');
      return;
    }
    const recognition = new SpeechRecognition();
    const current: NonNullable<typeof session.current> = { recognition, transcript: '', interrupted: false };
    session.current = current;
    recognition.lang = language === 'te' ? 'te-IN' : 'en-IN';
    recognition.continuous = nextMode === 'conversation';
    recognition.interimResults = true;
    const submit = () => {
      if (session.current !== current) return;
      const text = current.transcript.trim().slice(0, 1800);
      current.transcript = '';
      current.interrupted = false;
      setInterim('');
      if (text.length < 2) return;
      if (nextMode === 'dictation') {
        stop();
        handlers.current.onDictation(text);
      } else handlers.current.onQuestion(text);
    };
    recognition.onstart = () => { if (session.current === current) setStatus('listening'); };
    recognition.onresult = event => {
      if (session.current !== current) return;
      let partial = '';
      let final = '';
      for (let i = event.resultIndex; i < event.results.length; i++) {
        const result = event.results[i];
        if (result.isFinal) final += ' ' + result[0].transcript;
        else partial += ' ' + result[0].transcript;
      }
      const heard = normalize(final + partial);
      const speaking = normalize(handlers.current.speakerText);
      if (speaking && heard && speaking.includes(heard)) return;
      if (nextMode === 'conversation' && speaking && !current.interrupted && (final.trim() || heard.includes(' '))) {
        current.interrupted = true;
        handlers.current.onInterrupt();
      }
      if (final.trim()) {
        current.transcript += final;
        clearTimeout(current.send);
        current.send = window.setTimeout(submit, nextMode === 'conversation' ? 480 : 0);
      } else if (partial.trim() && current.transcript) {
        clearTimeout(current.send);
        current.send = window.setTimeout(submit, 1200);
      }
      setInterim((current.transcript + partial).trim());
    };
    recognition.onerror = event => {
      if (session.current !== current || event.error === 'aborted') return;
      if (event.error === 'no-speech' && nextMode === 'conversation') return;
      stop();
      setError(errors[event.error] ?? (event.error === 'no-speech'
        ? 'I did not hear any speech. Try again.' : 'Microphone transcription stopped. Try again or type your question.'));
    };
    let startedAt = 0;
    let quickEnds = 0;
    const begin = () => {
      if (session.current !== current) return;
      setStatus('starting');
      startedAt = performance.now();
      try {
        const track = current.microphone?.getAudioTracks()[0];
        if (track) recognition.start(track);
        else recognition.start();
      }
      catch {
        stop();
        setError('The microphone could not start. Check your browser permissions and try again.');
      }
    };
    recognition.onend = () => {
      if (session.current !== current) return;
      clearTimeout(current.send);
      submit();
      if (session.current !== current) return;
      if (nextMode !== 'conversation') { stop(); return; }
      quickEnds = performance.now() - startedAt < 900 ? quickEnds + 1 : 0;
      if (quickEnds >= 3) {
        stop();
        setError('Browser speech recognition stopped before it could hear you. Try Start listening again or return to text chat.');
      } else current.restart = window.setTimeout(begin, 250);
    };
    setMode(nextMode);
    if (!supportsMicrophoneTrack()) { begin(); return; }

    setStatus('starting');
    void navigator.mediaDevices.getUserMedia({
      audio: { channelCount: 1, echoCancellation: true, noiseSuppression: true, autoGainControl: true },
    }).then(stream => {
      if (session.current !== current) { stream.getTracks().forEach(track => track.stop()); return; }
      current.microphone = stream;
      const track = stream.getAudioTracks()[0];
      if (!track) { stop(); setError(errors['audio-capture']); return; }
      track.addEventListener('ended', () => {
        if (session.current !== current) return;
        stop();
        setError(errors['audio-capture']);
      }, { once: true });
      begin();
    }).catch((error: unknown) => {
      if (session.current !== current) return;
      stop();
      const name = error instanceof DOMException ? error.name : '';
      setError(name === 'NotAllowedError' || name === 'SecurityError' ? errors['not-allowed']
        : name === 'NotFoundError' || name === 'NotReadableError' ? errors['audio-capture']
        : 'The microphone could not start. Check your browser permissions and try again.');
    });
  }

  return { status, interim, error, mode, start, stop };
}

export type TutorRecognition = ReturnType<typeof useTutorRecognition>;
