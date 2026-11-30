import { useEffect, useRef, type ReactNode } from 'react';
import { Mic, MicOff, Pause, Play, RotateCcw, Square, X } from 'lucide-react';
import type { TutorRecognition } from './tutor-recognition';
import type { SpeechLanguage, TutorSpeech } from './tutor-speech';

export function TutorVoiceRoom({ recognition, speech, busy, language, onLanguage, close, stopGeneration, restart, children }: {
  recognition: TutorRecognition;
  speech: TutorSpeech;
  busy: boolean;
  language: SpeechLanguage;
  onLanguage: (language: SpeechLanguage) => void;
  close: () => void;
  stopGeneration: () => void;
  restart: () => void;
  children: ReactNode;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const element = dialog.current;
    element?.showModal();
    return () => { element?.close(); };
  }, []);
  const phase = speech.playback?.phase;
  const playing = phase === 'playing' || phase === 'starting';
  const paused = phase === 'paused';
  const mic = recognition.mode === 'conversation';
  const status = playing ? phase === 'starting' ? 'Preparing audio' : 'Tutor speaking'
    : paused ? 'Speech paused' : busy ? 'Thinking'
    : recognition.status === 'starting' ? 'Connecting microphone'
    : mic ? 'Listening' : 'Microphone off';

  return <dialog ref={dialog} className="tutor-voice-room" aria-labelledby="voice-room-title"
    onCancel={event => { event.preventDefault(); close(); }}>
    <div className="tutor-voice-room-header">
      <h2 id="voice-room-title">Voice conversation</h2>
      <button type="button" className="icon-button" aria-label="Return to text chat" onClick={close}><X size={20} /></button>
    </div>
    <div className="tutor-orb-wrap">
      <div className="tutor-orb" data-active={mic || playing || busy} aria-hidden="true"><i /><i /><i /><i /><i /></div>
      <strong role="status">{status}</strong>
    </div>
    <div className="tutor-voice-transcript" aria-label="Voice conversation transcript">
      {children}
      {recognition.interim && <p className="tutor-interim">{recognition.interim}</p>}
    </div>
    {recognition.error && <p role="alert" className="tutor-voice-alert">{recognition.error}</p>}
    {speech.playback?.error && <p role="status" className="tutor-voice-alert">{speech.playback.error}</p>}
    <div className="tutor-voice-room-tools">
      <small>Microphone transcription uses your browser's speech service.</small>
      <label>Microphone language
        <select value={language} onChange={event => onLanguage(event.target.value === 'te' ? 'te' : 'en')}>
          <option value="en">English (India)</option>
          <option value="te">Telugu / Tenglish</option>
        </select>
      </label>
      <div className="actions">
        <button type="button" className="button secondary" onClick={mic ? recognition.stop : () => recognition.start('conversation', language)}>
          {mic ? <MicOff size={17} /> : <Mic size={17} />} {mic ? 'Mute microphone' : 'Start listening'}
        </button>
        {busy && <button type="button" className="button secondary" onClick={stopGeneration}><Square size={16} /> Stop generating</button>}
        <button type="button" className="button secondary" onClick={() => speech.enable(!speech.preferences.enabled)}>
          {speech.preferences.enabled ? 'Turn off speech' : 'Turn on speech'}
        </button>
        {(playing || paused) && <>
          <button type="button" className="button secondary" onClick={paused ? speech.resume : speech.pause}
            disabled={phase === 'starting'}>
            {paused ? <Play size={17} /> : <Pause size={17} />} {paused ? 'Resume speech' : 'Pause speech'}
          </button>
          <button type="button" className="button secondary" onClick={speech.stop}><Square size={16} /> Interrupt</button>
        </>}
        <button type="button" className="button secondary" onClick={restart}><RotateCcw size={16} /> Restart</button>
        <button type="button" className="button primary" onClick={close}>End voice session</button>
      </div>
    </div>
  </dialog>;
}
