import { memo, useEffect, useRef, useState } from 'react';
import { Pause, Play, Square, Volume2 } from 'lucide-react';
import { RichRenderer } from './rich-renderer';
import { readExplanation, speechLanguage, speechRates, type SpeechLanguage, type SpeechRate, type TutorSpeech } from './tutor-speech';
import './tutor-voice.css';

const languageNames = { en: 'English', te: 'Telugu' };
const Explanation = memo(RichRenderer);

function playbackTime(seconds: number) {
  const total = Math.floor(seconds);
  return Math.floor(total / 60) + ':' + String(total % 60).padStart(2, '0');
}

export function TutorVoiceReply({ id, content, language, speech }: {
  id: string;
  content: string;
  language: SpeechLanguage;
  speech: TutorSpeech;
}) {
  const explanation = useRef<HTMLDivElement>(null);
  const [text, setText] = useState('');
  useEffect(() => {
    setText(explanation.current ? readExplanation(explanation.current) : '');
  }, [content, language]);
  const spokenLanguage = text ? speechLanguage(text, language) : null;
  const compatibleVoices = spokenLanguage ? speech.matchingVoices(spokenLanguage) : [];
  const selectedVoice = spokenLanguage ? speech.preferences.voices[spokenLanguage] ?? '' : '';
  const playback = speech.playback?.id === id ? speech.playback : null;
  const phase = playback?.phase;
  const playing = phase === 'playing' || phase === 'starting';
  const paused = phase === 'paused';
  const unavailable = !speech.supported ? 'Voice playback is unavailable in this browser.'
    : !text ? 'This response has no text to read aloud.'
    : !spokenLanguage ? 'This response needs an English or Telugu voice explanation.'
    : !compatibleVoices.length && speech.voices.length ? `No ${languageNames[spokenLanguage]} voice is available on this device.` : '';
  const status = playback?.error || unavailable || (phase === 'starting' ? 'Starting playback…'
    : phase === 'playing' ? 'Playing' : phase === 'paused' ? 'Paused'
    : phase === 'finished' ? 'Finished' : !speech.voices.length ? 'Browser voices are loading or unavailable.' : '');

  return <>
    <div ref={explanation}><Explanation content={content} language={language} /></div>
    {speech.preferences.enabled && <section className="tutor-voice-player" aria-label="Voice explanation">
      <div className="tutor-voice-heading">
        <Volume2 size={17} aria-hidden="true" />
        <strong>Voice explanation</strong>
        {spokenLanguage && <span>{languageNames[spokenLanguage]} voice</span>}
        {phase === 'playing' && <span className="tutor-voice-wave" aria-hidden="true"><i /><i /><i /></span>}
      </div>
      <div className="tutor-voice-controls">
        <button
          type="button"
          className="button secondary"
          disabled={Boolean(unavailable)}
          onClick={() => {
            if (playing) speech.pause();
            else if (paused) speech.resume();
            else if (spokenLanguage) speech.play(id, text, spokenLanguage);
          }}
        >
          {playing ? <Pause size={15} aria-hidden="true" /> : <Play size={15} aria-hidden="true" />}
          {playing ? 'Pause' : paused ? 'Resume' : 'Play'}
        </button>
        <button type="button" className="button secondary" disabled={!playing && !paused} onClick={speech.stop}>
          <Square size={14} aria-hidden="true" /> Stop
        </button>
        <select aria-label="Playback speed" value={speech.preferences.rate} disabled={!speech.supported} title="Changes apply to the next speech segment" onChange={event => speech.updateSpeed(Number(event.target.value) as SpeechRate)}>
          {speechRates.map(rate => <option key={rate} value={rate}>{Number.isInteger(rate) ? rate.toFixed(1) : rate}×</option>)}
        </select>
      </div>
      {spokenLanguage && compatibleVoices.length > 1 && (
        <select className="tutor-voice-choice" aria-label={languageNames[spokenLanguage] + ' voice'} disabled={playing || paused} value={compatibleVoices.some(voice => voice.voiceURI === selectedVoice) ? selectedVoice : ''} onChange={event => speech.selectVoice(spokenLanguage, event.target.value)}>
          <option value="">Default {languageNames[spokenLanguage]} voice</option>
          {compatibleVoices.map(voice => <option key={voice.voiceURI} value={voice.voiceURI}>{voice.name}</option>)}
        </select>
      )}
      <div className="tutor-voice-progress">
        <progress className="meter" aria-label="Voice playback progress" max={100} value={playback?.percent ?? 0} />
        {playback?.elapsed != null && <time dateTime={`PT${Math.floor(playback.elapsed)}S`}>{playbackTime(playback.elapsed)}</time>}
      </div>
      {status && <small role="status" className="tutor-voice-status">{status}</small>}
    </section>}
  </>;
}
