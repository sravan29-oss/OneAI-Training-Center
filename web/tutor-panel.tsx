import { useEffect, useRef, useState } from 'react';
import { ArrowUp, AudioLines, Bot, CheckCircle2, Copy, HelpCircle, MessageSquarePlus, Mic, MicOff, Plus, RotateCcw, Send, Sparkles, Square, Trash2, X } from 'lucide-react';
import { useQueryClient } from '@tanstack/react-query';
import {
  formatDate,
  send,
  useData,
  type Course,
  type FacultyDoubtItem,
  type TutorThreadItem,
  type User,
} from './api';
import { RichRenderer } from './rich-renderer';
import { readExplanation, speechLanguage, useTutorSpeech, type SpeechLanguage } from './tutor-speech';
import { useTutorRecognition } from './tutor-recognition';
import { TutorVoiceRoom } from './tutor-voice-room';
import { streamTutorReply } from './tutor-chat-api';
import type { TutorCitation, TutorMode } from '../shared/tutor-chat';
import './tutor-chat.css';
import { TutorVoiceReply, TutorVoiceSettings } from './tutor-voice-player';
import { Data, Empty, Status } from './ui';

export type LessonContext = {
  courseId: string;
  courseTitle: string;
  weekId: string;
  weekNumber: number;
  dayNumber: number;
  lessonId: string;
  lessonTitle: string;
  currentSection?: string;
};


type PendingTurn = { question?: string; answer: string; regenerate?: boolean; stopped?: boolean; citations?: TutorCitation[] };
type SpokenReply = { id: string; text: string; language: SpeechLanguage };

export function AiTutorPanel({ courses, currentLesson, language, onLanguageChange, onClose }: {
  courses: Course[];
  currentLesson?: LessonContext;
  language: SpeechLanguage;
  onLanguageChange?: (lang: SpeechLanguage) => void;
  onClose?: () => void;
}) {
  const cache = useQueryClient();
  const statusQuery = useData<{ configured: boolean }>('/tutor/status');
  const [selectedCourseId, setSelectedCourseId] = useState<string | undefined>(currentLesson?.courseId);
  const [selectedWeekId, setSelectedWeekId] = useState(currentLesson?.weekId ?? '');
  const [selectedLessonId, setSelectedLessonId] = useState(currentLesson?.lessonId ?? '');
  const [threadId, setThreadId] = useState('');
  const [question, setQuestion] = useState('');
  const [pending, setPending] = useState<PendingTurn | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [copied, setCopied] = useState('');
  const [mode, setMode] = useState<TutorMode>('learning');
  const [grounding, setGrounding] = useState<'auto' | 'course'>('auto');
  const [voiceOpen, setVoiceOpen] = useState(false);
  const [microphoneLanguage, setMicrophoneLanguage] = useState<SpeechLanguage>(language);
  const [spoken, setSpoken] = useState<SpokenReply | null>(null);
  const [autoRead, setAutoRead] = useState(() => readTutorPreference('one-tutor-autoread', false));
  const [autoVoice, setAutoVoice] = useState(() => readTutorPreference('one-tutor-auto-voice', true));
  const [playbackScope, setPlaybackScope] = useState(0);
  const lastSpoken = useRef('');
  const request = useRef<AbortController>();
  const messageList = useRef<HTMLDivElement>(null);
  const spokenContent = useRef<HTMLDivElement>(null);
  const spokenText = useRef('');
  const actions = useRef<HTMLDetailsElement>(null);
  const activeCourse = currentLesson ? courses.find(course => course.id === currentLesson.courseId)
    : selectedCourseId === undefined ? courses[0] : courses.find(course => course.id === selectedCourseId);
  const activeModules = activeCourse?.modules ?? [];
  const activeModule = activeModules.find(week => week.id === selectedWeekId && !week.access?.locked);
  const unlockedLessons = (activeModule?.lessons ?? []).filter(lesson => !lesson.access?.locked);
  const activeLesson = unlockedLessons.find(lesson => lesson.id === selectedLessonId);
  const lessonId = currentLesson?.lessonId ?? activeLesson?.id;
  const courseId = currentLesson?.courseId ?? activeCourse?.id;
  const weekId = currentLesson?.weekId ?? activeModule?.id;
  const threadsPath = lessonId ? '/tutor/lessons/' + encodeURIComponent(lessonId) + '/threads'
    : courseId ? '/tutor/threads?' + new URLSearchParams({ courseId, ...(weekId && { weekId }) }) : '/tutor/threads';
  const threadsQuery = useData<TutorThreadItem[]>(threadsPath);
  const threads = threadsQuery.data ?? [];
  const activeThread = threadId === '__new__' ? undefined : threadId ? threads.find(item => item.id === threadId) : threads[0];
  const messages = activeThread?.messages ?? [];
  const lastMessage = messages.at(-1);
  const lastUserMessage = messages.slice().reverse().find(message => message.role === 'user');
  const speech = useTutorSpeech(threadsPath + '|' + playbackScope);
  const speechPlaying = speech.playback?.phase === 'playing' || speech.playback?.phase === 'starting' || speech.playback?.phase === 'paused';
  const recognition = useTutorRecognition({
    onQuestion: text => { stopGeneration(); void ask(text, { voice: true }); },
    onDictation: text => setQuestion(previous => [previous.trimEnd(), text].filter(Boolean).join(' ').slice(0, 1800)),
    onInterrupt: speech.stop,
    speakerText: speechPlaying ? spokenText.current : '',
  });

  useEffect(() => () => request.current?.abort(), []);
  useEffect(() => {
    stopGeneration();
    recognition.stop();
    setVoiceOpen(false);
    setThreadId('');
    setPending(null);
    setSpoken(null);
    setError('');
  }, [threadsPath]);
  useEffect(() => {
    if (messageList.current) messageList.current.scrollTop = messageList.current.scrollHeight;
  }, [messages.length, pending?.answer, busy]);
  useEffect(() => {
    try {
      localStorage.setItem('one-tutor-autoread', String(autoRead));
      localStorage.setItem('one-tutor-auto-voice', String(autoVoice));
    } catch {}
  }, [autoRead, autoVoice]);

  useEffect(() => {
    if (!spoken || lastSpoken.current === spoken.id) return;
    lastSpoken.current = spoken.id;
    if (speech.preferences.enabled && (voiceOpen ? autoVoice : autoRead)) replay();
  }, [spoken]);

  function stopGeneration() {
    const current = request.current;
    if (!current) return;
    request.current = undefined;
    current.abort();
    setBusy(false);
    setPending(previous => previous?.answer ? { ...previous, stopped: true } : null);
  }

  function resetChat(id = '__new__') {
    stopGeneration();
    speech.stop();
    setPlaybackScope(scope => scope + 1);
    setThreadId(id);
    setQuestion('');
    setPending(null);
    setSpoken(null);
    setError('');
  }

  function replay() {
    if (!spoken || !spokenContent.current || !speech.preferences.enabled) return;
    const text = readExplanation(spokenContent.current);
    const spokenLanguage = speechLanguage(text, spoken.language);
    if (!spokenLanguage || !text) return;
    if (!speech.useTeacher && !speech.matchingVoices(spokenLanguage).length) {
      setError('No ' + (spokenLanguage === 'te' ? 'Telugu' : 'English') + ' playback voice is available on this device. You can read the response transcript.');
      return;
    }
    spokenText.current = text;
    speech.play(spoken.id, text, spokenLanguage);
  }

  async function ask(promptText = question, options: { voice?: boolean; regenerate?: boolean } = {}) {
    const text = promptText.trim();
    if (request.current || (!options.regenerate && text.length < 2) || (options.regenerate && !activeThread)) return;
    const controller = new AbortController();
    request.current = controller;
    speech.stop();
    setSpoken(null);
    setBusy(true);
    setError('');
    setPending({ answer: '', question: options.regenerate ? undefined : text, regenerate: options.regenerate });
    if (!options.voice && !options.regenerate) setQuestion('');

    try {
      const reply = await streamTutorReply({
        question: options.regenerate ? undefined : text,
        regenerate: options.regenerate,
        mode: options.voice ? 'conversation' : mode,
        grounding,
        language: options.voice ? microphoneLanguage : language,
        threadId: activeThread?.id,
        courseId, weekId, lessonId, section: currentLesson?.currentSection,
      }, controller.signal, answer => {
        if (request.current === controller) setPending(item => item && { ...item, answer });
      });
      if (request.current !== controller) return;
      if (reply.threadId) {
        setThreadId(reply.threadId);
        await cache.invalidateQueries({ queryKey: [threadsPath], exact: true });
        if (request.current !== controller) return;
        const loaded = cache.getQueryData<TutorThreadItem[]>([threadsPath])?.find(item => item.id === reply.threadId);
        setPending(loaded?.messages.at(-1)?.text === reply.answer ? null
          : { answer: reply.answer, citations: reply.citations, question: options.regenerate ? undefined : text, regenerate: options.regenerate });
      } else {
        setPending({ answer: reply.answer, citations: reply.citations, question: options.regenerate ? undefined : text, regenerate: options.regenerate });
      }
      if (reply.configured !== false && (options.voice || autoRead)) {
        setSpoken({ id: 'spoken:' + performance.now(), text: reply.answer, language: options.voice ? microphoneLanguage : language });
      }
    } catch (error) {
      if (request.current !== controller) return;
      setError(error instanceof Error ? error.message : 'The tutor could not reply. Try again.');
      setPending(null);
      if (text && !options.regenerate) setQuestion(current => current || text);
    } finally {
      if (request.current === controller) {
        request.current = undefined;
        setBusy(false);
      }
    }
  }

  async function deleteChat() {
    if (!activeThread || !window.confirm('Delete this conversation and its messages?')) return;
    try {
      await send('/tutor/threads/' + encodeURIComponent(activeThread.id), 'DELETE');
      resetChat();
      await cache.invalidateQueries({ queryKey: [threadsPath], exact: true });
    } catch (error) {
      setError(error instanceof Error ? error.message : 'The conversation could not be deleted.');
    }
  }

  function openVoice() {
    speech.stop();
    setSpoken(null);
    setVoiceOpen(true);
    setMicrophoneLanguage(language);
    recognition.start('conversation', language);
  }

  function closeVoice() {
    recognition.stop();
    speech.stop();
    setVoiceOpen(false);
  }

  const subtitle = currentLesson ? 'Day ' + currentLesson.dayNumber + ' · ' + currentLesson.lessonTitle
    : activeLesson ? 'Day ' + activeLesson.day + ' · ' + activeLesson.title : activeCourse?.title ?? 'General chat';
  const starters = courseId ? [lessonId ? 'Explain this lesson simply with an example' : 'Explain the main ideas in this course', 'Summarize this ' + (lessonId ? 'lesson' : 'course'), 'What do the uploaded PDFs cover?']
    : ['Explain artificial intelligence simply', 'How do I build a website with React?', 'Help me prepare for an interview'];
  const followUps = (lastMessage?.language ?? language) === 'te'
    ? ['ఒక ఉదాహరణ ఇవ్వండి', 'ఇంకా సులభంగా వివరించండి']
    : ['Give me an example', 'Explain that in Telugu'];

  return <aside className="tutor-panel tutor-chat card" aria-label="AI Tutor">
    <div className="tutor-header">
      <div className="tutor-title">
        <span className="tutor-badge"><Bot size={18} /></span>
        <div className="tutor-title-text"><strong>One AI Tutor</strong><small>{subtitle}</small></div>
      </div>
      <div className="actions tutor-controls">
        <button type="button" className="button secondary" disabled={busy} onClick={() => resetChat()}><MessageSquarePlus size={16} /> New chat</button>
        {onClose && <button type="button" className="icon-button" aria-label="Close AI Tutor" onClick={onClose}><X size={18} /></button>}
      </div>
    </div>

    <div className="tutor-chat-settings">
      <label><span className="sr-only">Response mode</span>
        <select value={mode} onChange={event => setMode(event.target.value === 'conversation' ? 'conversation' : 'learning')}>
          <option value="learning">Learning mode</option><option value="conversation">Conversation mode</option>
        </select>
      </label>
      {onLanguageChange && <label><span className="sr-only">Tutor language</span>
        <select value={language} onChange={event => onLanguageChange(event.target.value === 'te' ? 'te' : 'en')}>
          <option value="en">English</option><option value="te">తెలుగు</option>
        </select>
      </label>}
      <TutorVoiceSettings speech={speech} autoRead={autoRead} onAutoRead={setAutoRead} autoVoice={autoVoice} onAutoVoice={setAutoVoice} />
    </div>

    {currentLesson ? <div className="tutor-context-chip">
      <Sparkles size={14} /><span>{currentLesson.courseTitle} · Week {currentLesson.weekNumber} · Day {currentLesson.dayNumber}
        {currentLesson.currentSection ? ' · ' + currentLesson.currentSection : ''}</span>
    </div> : <div className="tutor-fields">
      <label>Course
        <select value={activeCourse?.id ?? ''} disabled={busy} onChange={event => {
          setSelectedCourseId(event.target.value);
          setSelectedWeekId('');
          setSelectedLessonId('');
          setGrounding('auto');
          setQuestion('');
        }}>
          <option value="">General chat</option>
          {courses.map(course => <option key={course.id} value={course.id}>{course.title}</option>)}
        </select>
      </label>
      {activeCourse && <>
        <label>Week (optional)
          <select value={activeModule?.id ?? ''} disabled={busy || !activeModules.length} onChange={event => {
            setSelectedWeekId(event.target.value);
            setSelectedLessonId('');
          }}>
            <option value="">All weeks</option>
            {activeModules.map(week => <option key={week.id} value={week.id} disabled={week.access?.locked}>
              Week {week.position} · {week.title}{week.access?.locked ? ' (Locked)' : ''}
            </option>)}
          </select>
        </label>
        <label>Day &amp; Lesson (optional)
          <select value={activeLesson?.id ?? ''} disabled={busy || !unlockedLessons.length} onChange={event => setSelectedLessonId(event.target.value)}>
            <option value="">{activeModule ? 'Whole week' : 'Whole course'}</option>
            {unlockedLessons.map(lesson => <option key={lesson.id} value={lesson.id}>Day {lesson.day} · {lesson.title}</option>)}
          </select>
        </label>
      </>}
    </div>}

    {threads.length > 0 && <div className="tutor-threads">
      <label><span className="sr-only">Conversation history</span>
        <select value={activeThread?.id ?? ''} disabled={busy} onChange={event => resetChat(event.target.value || '__new__')}>
          <option value="">New conversation</option>
          {threads.map(thread => <option key={thread.id} value={thread.id}>{thread.title}</option>)}
        </select>
      </label>
      {activeThread && <button type="button" className="icon-button" aria-label="Delete conversation" disabled={busy} onClick={() => void deleteChat()}><Trash2 size={16} /></button>}
    </div>}
    {statusQuery.data && !statusQuery.data.configured && <Status error="Live tutor replies are unavailable. Contact the training center or use Ask Faculty." />}
    {threadsQuery.isError && <button className="button secondary" onClick={() => void threadsQuery.refetch()}>Retry loading conversations</button>}

    <div ref={messageList} className="tutor-messages" aria-label="Chat messages">
      {!messages.length && !pending && <div className="tutor-welcome">
        <span className="tutor-welcome-icon" aria-hidden="true"><Sparkles size={24} /></span>
        <h2>What would you like to learn?</h2>
        <div className="tutor-starters">
          {starters.map(item => <button key={item} type="button" className="button secondary" onClick={() => void ask(item)}>{item}</button>)}
        </div>
      </div>}
      {messages.map(message => pending?.regenerate && busy && message.id === lastMessage?.id ? null : (
        <article key={message.id} className={'tutor-msg tutor-msg-' + message.role}>
          <div className="tutor-msg-meta">
            <strong>{message.role === 'user' ? 'You' : 'AI Tutor'}</strong>
            {message.role === 'assistant' && <div className="actions">
              <button type="button" className="icon-button copy-response" aria-label="Copy response"
                title={copied === message.id ? 'Response copied' : 'Copy response'}
                onClick={() => void navigator.clipboard.writeText(message.text).then(() => setCopied(message.id)).catch(() => setError('Select the response text to copy it.'))}>
                {copied === message.id ? <CheckCircle2 size={15} /> : <Copy size={15} />}
              </button>
              {message.id === lastMessage?.id && <button type="button" className="icon-button" aria-label="Regenerate response"
                title="Regenerate response" disabled={busy} onClick={() => void ask('', { regenerate: true })}><RotateCcw size={15} /></button>}
            </div>}
          </div>
          {message.role === 'assistant'
            ? <TutorVoiceReply id={message.id} content={message.text} language={message.language === 'te' ? 'te' : 'en'} speech={speech} />
            : <p className="tutor-user-text">{message.text}</p>}
          {!!message.citations?.length && <div className="tutor-citations" aria-label="Sources">
            {message.citations.map((citation, index) => <span className="tag" key={index}>{citation.source}</span>)}
          </div>}
        </article>
      ))}
      {pending && <>
        {pending.question && <article className="tutor-msg tutor-msg-user"><strong>You</strong><p className="tutor-user-text">{pending.question}</p></article>}
        <article className="tutor-msg tutor-msg-assistant" aria-busy={busy}>
          <strong>AI Tutor</strong>
          {pending.answer ? busy ? <p className="tutor-stream-text">{pending.answer}</p>
            : <TutorVoiceReply id="pending-reply" content={pending.answer} language={language} speech={speech} />
            : <p className="tutor-thinking" role="status"><span className="typing-dots" aria-hidden="true"><i /><i /><i /></span>Thinking…</p>}
          {!!pending.citations?.length && <div className="tutor-citations" aria-label="Sources">
            {pending.citations.map((cite, index) => <span className="tag" key={index}>{cite.source}</span>)}
          </div>}
          {pending.stopped && <small role="status">Response stopped</small>}
        </article>
      </>}
    </div>
    {!busy && lastMessage?.role === 'assistant' && !pending && <div className="tutor-followups" aria-label="Suggested follow-up questions">
      {followUps.map(item => <button key={item} type="button" className="button secondary" onClick={() => void ask(item)}>{item}</button>)}
    </div>}

    <Status error={error} />
    {!voiceOpen && recognition.error && <Status error={recognition.error} />}
    {!voiceOpen && recognition.interim && <p className="tutor-interim">{recognition.interim}</p>}
    <form className="tutor-composer" onSubmit={event => { event.preventDefault(); void ask(); }}>
      <details className="tutor-composer-actions" ref={actions}>
        <summary className="icon-button" aria-label="Tutor actions"><Plus size={21} /></summary>
        <div className="tutor-composer-menu">
          <button type="button" className="button secondary" disabled={busy} onClick={() => { resetChat(); if (actions.current) actions.current.open = false; }}>New chat</button>
          <button type="button" className="button secondary" disabled={!courseId || busy} aria-pressed={grounding === 'course'} onClick={() => {
            setGrounding(current => current === 'course' ? 'auto' : 'course');
            if (actions.current) actions.current.open = false;
          }}>{grounding === 'course' ? 'Use automatic context' : 'Search course materials'}</button>
        </div>
      </details>
      <textarea aria-label="Tutor question" value={question} placeholder="Ask anything..." maxLength={1800} rows={1}
        onChange={event => setQuestion(event.target.value)} onKeyDown={event => {
          if (event.key !== 'Enter' || event.shiftKey || event.nativeEvent.isComposing) return;
          event.preventDefault();
          void ask();
        }} />
      <button type="button" className="icon-button" aria-label={recognition.mode === 'dictation' ? 'Stop dictation' : 'Dictate a question'}
        title="Dictate a question" onClick={() => recognition.mode === 'dictation' ? recognition.stop() : recognition.start('dictation', language)}>
        {recognition.mode === 'dictation' ? <MicOff size={19} /> : <Mic size={19} />}
      </button>
      <button type="button" className="icon-button tutor-voice-launch" aria-label="Start voice conversation" title="Start voice conversation" onClick={openVoice}>
        <AudioLines size={21} />
      </button>
      {busy ? <button type="button" className="icon-button tutor-send-button" aria-label="Stop generating" title="Stop generating" onClick={stopGeneration}><Square size={17} /></button>
        : question.trim().length >= 2 && <button type="submit" className="icon-button tutor-send-button" aria-label="Send" title="Send"><ArrowUp size={20} /></button>}
    </form>
    {grounding === 'course' && <small className="tutor-grounding-note">Using course materials</small>}
    {spoken && <div ref={spokenContent} hidden><RichRenderer content={spoken.text} language={spoken.language} /></div>}

    {voiceOpen && <TutorVoiceRoom recognition={recognition} speech={speech} busy={busy} language={microphoneLanguage}
      onLanguage={value => {
        setMicrophoneLanguage(value);
        if (recognition.mode === 'conversation') recognition.start('conversation', value);
      }}
      close={closeVoice} stopGeneration={stopGeneration} restart={() => {
        if (!window.confirm('Start a new voice conversation? This chat stays in your history.')) return;
        resetChat();
        recognition.start('conversation', microphoneLanguage);
      }}>
      {(pending?.question || lastUserMessage?.text) &&
        <p className="tutor-user-text"><strong>You</strong> {pending?.question ?? lastUserMessage?.text}</p>}
      {busy && pending?.answer ? <p className="tutor-stream-text">{pending.answer}</p>
        : (pending?.answer ?? spoken?.text ?? (lastMessage?.role === 'assistant' ? lastMessage.text : '')) &&
        <RichRenderer content={pending?.answer ?? spoken?.text ?? lastMessage?.text ?? ''} language={spoken?.language ?? microphoneLanguage} />}
      {error && <p role="alert" className="tutor-voice-alert">{error}</p>}
      {spoken && !speechPlaying && speech.preferences.enabled && <button type="button" className="button secondary" onClick={replay}>Play response</button>}
      {!speech.preferences.enabled && <small>Voice playback is off. Enable it in Voice settings.</small>}
    </TutorVoiceRoom>}
  </aside>;
}

function readTutorPreference(key: string, defaultValue: boolean) {
  try { return localStorage.getItem(key) == null ? defaultValue : localStorage.getItem(key) === 'true'; }
  catch { return defaultValue; }
}

export function AskFacultyLessonSection({
  lessonId,
  sectionKey,
}: {
  lessonId: string;
  sectionKey?: string;
}) {
  const cache = useQueryClient();
  const path = '/tutor/doubts?lessonId=' + encodeURIComponent(lessonId);
  const query = useData<FacultyDoubtItem[]>(path);
  const [title, setTitle] = useState('');
  const [question, setQuestion] = useState('');
  const [replyDrafts, setReplyDrafts] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [message, setMessage] = useState('');

  const submitQuestion = async () => {
    if (!question.trim()) return;
    setBusy(true);
    setError('');
    setMessage('');
    try {
      await send('/tutor/lessons/' + encodeURIComponent(lessonId) + '/doubts', 'POST', {
        title: title.trim() || undefined,
        sectionKey: sectionKey || undefined,
        question: question.trim(),
      });
      setTitle('');
      setQuestion('');
      setMessage('Your question was sent to your faculty.');
      void cache.invalidateQueries({ queryKey: [path] });
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  };

  const sendReply = async (doubtId: string) => {
    const text = (replyDrafts[doubtId] ?? '').trim();
    if (!text) return;
    setBusy(true);
    setError('');
    try {
      await send('/tutor/doubts/' + encodeURIComponent(doubtId) + '/replies', 'POST', { body: text });
      setReplyDrafts(d => ({ ...d, [doubtId]: '' }));
      void cache.invalidateQueries({ queryKey: [path] });
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="stack">
      <div className="card form">
        <h3><HelpCircle size={18} /> Ask Faculty</h3>
        <p className="muted">Have a question about this lesson or assignment? Your assigned instructor will respond and you will receive a notification.</p>
        <label>
          Topic (optional)
          <input value={title} onChange={e => setTitle(e.target.value)} placeholder="e.g. Question about Step 3" maxLength={180} />
        </label>
        <label>
          Your question
          <textarea rows={3} value={question} onChange={e => setQuestion(e.target.value)} placeholder="Describe what you tried and where you need clarification…" />
        </label>
        <button type="button" className="button primary" disabled={busy || !question.trim()} onClick={() => void submitQuestion()}>
          Send to faculty
        </button>
        <Status error={error} message={message} />
      </div>

      <Data query={query}>
        {items => items.length ? (
          <div className="stack">
            {items.map(doubt => (
              <article className="card stack" key={doubt.id}>
                <div className="list-row">
                  <div>
                    <strong>{doubt.title || doubt.lesson.title}</strong>
                    <small>Asked {formatDate(doubt.createdAt)}</small>
                  </div>
                  <span className="tag">{doubt.status}</span>
                </div>
                <div className="doubt-thread">
                  {doubt.replies.length ? doubt.replies.map(r => (
                    <div key={r.id} className={'doubt-msg doubt-' + r.author.roleName.toLowerCase()}>
                      <strong>{r.author.name} ({r.author.roleName.toLowerCase()})</strong>
                      <p>{r.body}</p>
                      <small>{formatDate(r.createdAt)}</small>
                    </div>
                  )) : (
                    <>
                      <div className="doubt-msg doubt-student"><strong>You</strong><p>{doubt.question}</p></div>
                      {doubt.reply && <div className="doubt-msg doubt-faculty"><strong>Faculty</strong><p>{doubt.reply}</p></div>}
                    </>
                  )}
                </div>
                {doubt.status !== 'RESOLVED' && (
                  <div className="tutor-input-row">
                    <input
                      value={replyDrafts[doubt.id] ?? ''}
                      onChange={e => setReplyDrafts(d => ({ ...d, [doubt.id]: e.target.value }))}
                      placeholder="Add a follow-up note…"
                    />
                    <button type="button" className="button secondary" disabled={busy} onClick={() => void sendReply(doubt.id)}>
                      Reply
                    </button>
                  </div>
                )}
              </article>
            ))}
          </div>
        ) : <Empty>You have not raised any faculty questions for this lesson yet.</Empty>}
      </Data>
    </div>
  );
}

export function FacultyDoubtsPage({ courses, user }: { courses: Course[]; user: User }) {
  const isStaff = user.roleName !== 'STUDENT';
  const cache = useQueryClient();
  const [courseId, setCourseId] = useState('');
  const [week, setWeek] = useState('');
  const [day, setDay] = useState('');
  const [lessonId, setLessonId] = useState('');
  const [studentId, setStudentId] = useState('');
  const [status, setStatus] = useState('');
  const [replyMap, setReplyMap] = useState<Record<string, string>>({});
  const [error, setError] = useState('');

  const params = new URLSearchParams();
  if (courseId) params.set('courseId', courseId);
  if (week) params.set('week', week);
  if (day) params.set('day', day);
  if (lessonId) params.set('lessonId', lessonId);
  if (studentId) params.set('studentId', studentId);
  if (status) params.set('status', status);

  const path = '/tutor/doubts' + (params.toString() ? '?' + params.toString() : '');
  const query = useData<FacultyDoubtItem[]>(path);
  const studentsQuery = useData<{ studentId: string; user: User }[]>('/staff/students', isStaff);

  const selectedCourse = courses.find(c => c.id === courseId);
  const availableLessons = (selectedCourse ? [selectedCourse] : courses).flatMap(c => c.modules.flatMap(m => m.lessons));

  const postReply = async (doubtId: string, nextStatus?: 'OPEN' | 'ANSWERED' | 'RESOLVED') => {
    const body = (replyMap[doubtId] ?? '').trim();
    if (!body && nextStatus !== 'RESOLVED') return;
    setError('');
    try {
      await send('/tutor/doubts/' + encodeURIComponent(doubtId) + '/replies', 'POST', {
        body: body || 'Marked as resolved.',
        status: nextStatus,
      });
      setReplyMap(m => ({ ...m, [doubtId]: '' }));
      void cache.invalidateQueries({ queryKey: [path] });
    } catch (err) {
      setError((err as Error).message);
    }
  };

  return (
    <div className="stack">
      <div className="card">
        <div className="editor-columns">
          <label>
            Course
            <select value={courseId} onChange={e => { setCourseId(e.target.value); setLessonId(''); }}>
              <option value="">All courses</option>
              {courses.map(c => <option key={c.id} value={c.id}>{c.title}</option>)}
            </select>
          </label>
          <label>
            Week
            <input type="number" min={1} max={200} value={week} onChange={e => setWeek(e.target.value)} placeholder="Any week" />
          </label>
          <label>
            Day
            <input type="number" min={1} max={730} value={day} onChange={e => setDay(e.target.value)} placeholder="Any day" />
          </label>
          <label>
            Lesson
            <select value={lessonId} onChange={e => setLessonId(e.target.value)}>
              <option value="">All lessons</option>
              {availableLessons.map(l => <option key={l.id} value={l.id}>Day {l.day} · {l.title}</option>)}
            </select>
          </label>
          {isStaff && (
            <label>
              Student
              <select value={studentId} onChange={e => setStudentId(e.target.value)}>
                <option value="">All students</option>
                {(studentsQuery.data ?? []).map(s => <option key={s.studentId} value={s.studentId}>{s.user.name}</option>)}
              </select>
            </label>
          )}
          <label>
            Status
            <select value={status} onChange={e => setStatus(e.target.value)}>
              <option value="">All statuses</option>
              <option value="OPEN">Open</option>
              <option value="ANSWERED">Answered</option>
              <option value="RESOLVED">Resolved</option>
            </select>
          </label>
        </div>
      </div>

      <Status error={error} />

      <Data query={query}>
        {items => items.length ? (
          <div className="stack">
            {items.map(item => (
              <article className="card stack" key={item.id}>
                <div className="list-row">
                  <div>
                    <strong>{item.title || item.lesson.title}</strong>
                    <small>
                      Week {item.lesson.module.position} · Day {item.lesson.day} · {item.lesson.title}
                      {item.student?.user ? ` · Student: ${item.student.user.name} (${item.student.user.email})` : ''}
                      {' · Updated ' + formatDate(item.updatedAt)}
                    </small>
                  </div>
                  <span className="tag">{item.status}</span>
                </div>

                <div className="doubt-thread">
                  {item.replies.length ? item.replies.map(r => (
                    <div key={r.id} className={'doubt-msg doubt-' + r.author.roleName.toLowerCase()}>
                      <strong>{r.author.name} ({r.author.roleName.toLowerCase()})</strong>
                      <p>{r.body}</p>
                      <small>{formatDate(r.createdAt)}</small>
                    </div>
                  )) : (
                    <>
                      <div className="doubt-msg doubt-student"><strong>Student</strong><p>{item.question}</p></div>
                      {item.reply && <div className="doubt-msg doubt-faculty"><strong>Faculty</strong><p>{item.reply}</p></div>}
                    </>
                  )}
                </div>

                <div className="stack">
                  <textarea
                    rows={2}
                    value={replyMap[item.id] ?? ''}
                    onChange={e => setReplyMap(m => ({ ...m, [item.id]: e.target.value }))}
                    placeholder={isStaff ? 'Write faculty answer or guidance…' : 'Reply to faculty…'}
                  />
                  <div className="actions">
                    <button
                      type="button"
                      className="button primary"
                      disabled={!(replyMap[item.id] ?? '').trim()}
                      onClick={() => void postReply(item.id, isStaff ? 'ANSWERED' : 'OPEN')}
                    >
                      <Send size={15} /> {isStaff ? 'Send faculty reply' : 'Send follow-up'}
                    </button>
                    {isStaff && item.status !== 'RESOLVED' && (
                      <button
                        type="button"
                        className="button secondary"
                        onClick={() => void postReply(item.id, 'RESOLVED')}
                      >
                        <CheckCircle2 size={15} /> Mark resolved
                      </button>
                    )}
                  </div>
                </div>
              </article>
            ))}
          </div>
        ) : <Empty>No questions match your selected filters.</Empty>}
      </Data>
    </div>
  );
}
