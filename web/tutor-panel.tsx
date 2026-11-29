import { useEffect, useState } from 'react';
import { Bot, CheckCircle2, Copy, HelpCircle, MessageSquarePlus, Send, Sparkles, Trash2, X } from 'lucide-react';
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
import { useTutorSpeech } from './tutor-speech';
import { TutorVoiceReply } from './tutor-voice-player';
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

type AskResponse = {
  needsContext?: boolean;
  threadId: string | null;
  answer: string;
  citations?: { source: string; kind: string }[];
  provider?: string;
  usedGeneralKnowledge?: boolean;
};

export function AiTutorPanel({
  courses,
  currentLesson,
  language,
  onLanguageChange,
  onClose,
}: {
  courses: Course[];
  currentLesson?: LessonContext;
  language: 'en' | 'te';
  onLanguageChange?: (lang: 'en' | 'te') => void;
  onClose?: () => void;
}) {
  const cache = useQueryClient();
  const statusQuery = useData<{ configured: boolean; provider: string; model: string | null }>('/tutor/status', true);
  const [selectedCourseId, setSelectedCourseId] = useState(currentLesson?.courseId ?? courses[0]?.id ?? '');
  const [selectedWeekId, setSelectedWeekId] = useState(currentLesson?.weekId ?? '');
  const [selectedLessonId, setSelectedLessonId] = useState(currentLesson?.lessonId ?? '');
  const [threadId, setThreadId] = useState<string>('');
  const [question, setQuestion] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [copied, setCopied] = useState('');
  const [pendingReply, setPendingReply] = useState<{ question: string; language: 'en' | 'te'; answer?: string } | null>(null);

  useEffect(() => {
    if (currentLesson) {
      setSelectedCourseId(currentLesson.courseId);
      setSelectedWeekId(currentLesson.weekId);
      setSelectedLessonId(currentLesson.lessonId);
      setThreadId('');
    }
  }, [currentLesson?.lessonId]);

  const activeCourse = courses.find(c => c.id === selectedCourseId) ?? courses[0];
  const activeModules = activeCourse?.modules ?? [];
  const activeModule = activeModules.find(m => m.id === selectedWeekId && !m.access?.locked);
  const unlockedLessons = (activeModule?.lessons ?? []).filter(l => !l.access?.locked);
  const resolvedLesson = currentLesson ?? (() => {
    const lesson = unlockedLessons.find(l => l.id === selectedLessonId);
    if (!lesson || !activeCourse || !activeModule) return undefined;
    return {
      courseId: activeCourse.id,
      courseTitle: activeCourse.title,
      weekId: activeModule.id,
      weekNumber: activeModule.position,
      dayNumber: lesson.day,
      lessonId: lesson.id,
      lessonTitle: lesson.title,
      currentSection: undefined,
    };
  })();

  const threadsPath = resolvedLesson
    ? '/tutor/lessons/' + encodeURIComponent(resolvedLesson.lessonId) + '/threads'
    : '/tutor/threads?' + new URLSearchParams({ courseId: activeCourse?.id ?? '', ...(activeModule && { weekId: activeModule.id }) });
  const threadsQuery = useData<TutorThreadItem[]>(threadsPath, Boolean(resolvedLesson || activeCourse));
  const threads = threadsQuery.data ?? [];
  const activeThread = threadId === '__new__' ? null : threads.find(t => t.id === threadId) ?? threads[0] ?? null;
  const speech = useTutorSpeech(threadsPath + '|' + (activeThread?.id ?? threadId));
  const canAsk = Boolean(resolvedLesson || activeCourse);

  const ask = async (promptText?: string) => {
    const text = (promptText ?? question).trim();
    if (busy || !canAsk || text.length < 2) return;
    speech.stop();
    setBusy(true);
    setError('');
    setPendingReply({ question: text, language });
    if (!promptText) setQuestion('');

    try {
      const resp = await send<AskResponse>('/tutor/ask', 'POST', {
        question: text,
        language,
        section: resolvedLesson?.currentSection,
        threadId: activeThread?.id,
        courseId: resolvedLesson?.courseId ?? activeCourse?.id,
        weekId: resolvedLesson?.weekId ?? activeModule?.id,
        lessonId: resolvedLesson?.lessonId,
      });
      if (resp.needsContext) throw new Error('The AI Tutor could not use the selected course. Refresh the page and try again.');
      if (resp.threadId) {
        setThreadId(resp.threadId);
        setPendingReply(null);
      } else {
        setPendingReply({ question: text, answer: resp.answer, language });
      }
      await cache.invalidateQueries({ queryKey: [threadsPath] });
    } catch (err) {
      setError((err as Error).message);
      setPendingReply(null);
    } finally {
      setBusy(false);
    }
  };

  const starters = language === 'te'
    ? [
        'ఈ పాఠాన్ని సులభమైన తెలుగులో వివరించండి',
        'ఒక నిజ జీవిత ఉదాహరణ ఇవ్వండి',
        'ప్రాక్టికల్ అభ్యాసానికి సూచన ఇవ్వండి',
      ]
    : [
        'Explain this concept simply with an example',
        'Give me a step-by-step walkthrough',
        'Give me a hint for today’s practical exercise',
      ];

  return (
    <aside className="tutor-panel card" aria-label="AI Tutor">
      <div className="tutor-header">
        <div className="tutor-title">
          <span className="tutor-badge"><Bot size={18} /></span>
          <div className="tutor-title-text">
            <strong>One AI Tutor</strong>
            <small>{resolvedLesson ? `Day ${resolvedLesson.dayNumber} · ${resolvedLesson.lessonTitle}` : activeCourse?.title ?? 'Select an enrolled course'}</small>
          </div>
        </div>
        <div className="actions tutor-controls">
          {onLanguageChange && (
            <div className="segmented" aria-label="Tutor language">
              <button type="button" aria-pressed={language === 'en'} onClick={() => onLanguageChange('en')}>EN</button>
              <button type="button" aria-pressed={language === 'te'} onClick={() => onLanguageChange('te')}>TE</button>
            </div>
          )}
          <button
            type="button"
            className="button secondary"
            disabled={busy}
            onClick={() => {
              setThreadId('__new__');
              setPendingReply(null);
            }}
          >
            <MessageSquarePlus size={15} /> New chat
          </button>
          {onClose && (
            <button type="button" className="icon-button" aria-label="Close AI Tutor" onClick={onClose}>
              <X size={18} />
            </button>
          )}
        </div>
      </div>

      {speech.supported && <details className="tutor-voice-settings">
        <summary>Voice settings</summary>
        <label><input type="checkbox" checked={speech.preferences.enabled} onChange={event => speech.enable(event.target.checked)} /> Enable voice explanations</label>
      </details>}

      {currentLesson ? (
        <div className="tutor-context-chip">
          <Sparkles size={14} />
          <span>
            {currentLesson.courseTitle} · Week {currentLesson.weekNumber} · Day {currentLesson.dayNumber}
            {currentLesson.currentSection ? ' · ' + currentLesson.currentSection : ''}
          </span>
        </div>
      ) : (
        <div className="tutor-selector">
          <div className="tutor-fields">
            <label>
              Course
              <select
                value={activeCourse?.id ?? ''}
                disabled={busy}
                onChange={e => {
                  setSelectedCourseId(e.target.value);
                  setSelectedWeekId('');
                  setQuestion('');
                  setSelectedLessonId('');
                  setThreadId('');
                  setPendingReply(null);
                  setError('');
                }}
              >
                {!courses.length && <option value="">No enrolled courses</option>}
                {courses.map(c => <option key={c.id} value={c.id}>{c.title}</option>)}
              </select>
            </label>
            <label>
              Week (optional)
              <select
                value={activeModule?.id ?? ''}
                disabled={busy || !activeModules.length}
                onChange={e => {
                  setSelectedWeekId(e.target.value);
                  setSelectedLessonId('');
                  setQuestion('');
                  setThreadId('');
                  setPendingReply(null);
                  setError('');
                }}
              >
                <option value="">All weeks</option>
                {activeModules.map(m => (
                  <option key={m.id} value={m.id} disabled={m.access?.locked}>
                    Week {m.position} · {m.title} {m.access?.locked ? '(Locked)' : ''}
                  </option>
                ))}
              </select>
            </label>
            <label>
              Day & Lesson (optional)
              <select
                value={resolvedLesson?.lessonId ?? ''}
                disabled={busy || !unlockedLessons.length}
                onChange={e => {
                  setSelectedLessonId(e.target.value);
                  setThreadId('');
                  setPendingReply(null);
                  setError('');
                }}
              >
                <option value="">{activeModule ? 'Whole week' : 'Whole course'}</option>
                {unlockedLessons.map(l => (
                  <option key={l.id} value={l.id}>Day {l.day} · {l.title}</option>
                ))}
              </select>
            </label>
          </div>
        </div>
      )}

      {statusQuery.data && !statusQuery.data.configured && (
        <div className="status status-error" role="status">
          External AI provider is not configured on the server. Set `TUTOR_API_KEY` or `GEMINI_API_KEY` in `.env` and restart the API server for live AI replies.
        </div>
      )}

      {threads.length > 0 && (
        <div className="tutor-threads">
          <label>
            <span className="sr-only">Conversation history</span>
            <select
              value={threadId === '__new__' ? '' : (activeThread?.id ?? '')}
              onChange={e => setThreadId(e.target.value || '__new__')}
            >
              <option value="">New conversation</option>
              {threads.map(t => (
                <option key={t.id} value={t.id}>
                  {t.title} ({t.messages.length} msgs)
                </option>
              ))}
            </select>
          </label>
          {activeThread && threadId !== '__new__' && (
            <button
              type="button"
              className="icon-button"
              aria-label="Delete conversation"
              onClick={async () => {
                await send('/tutor/threads/' + activeThread.id, 'DELETE');
                setThreadId('__new__');
                void cache.invalidateQueries({ queryKey: [threadsPath] });
              }}
            >
              <Trash2 size={15} />
            </button>
          )}
        </div>
      )}

      <div className="tutor-messages">
        {(!activeThread || threadId === '__new__') && !pendingReply ? (
          <div className="tutor-welcome">
            <p>
              {resolvedLesson
                ? language === 'te'
                  ? `మీరు ప్రస్తుతం "${resolvedLesson.lessonTitle}" చదువుతున్నారు. ఈ పాఠంలోని సిద్ధాంతం, PDF నోట్స్, లేదా ఉదాహరణల గురించి ఏదైనా అడగండి.`
                  : `You are studying "${resolvedLesson.lessonTitle}". Ask for simpler explanations, Telugu translations, practical hints, or references from uploaded PDFs.`
                : language === 'te'
                  ? canAsk ? 'ఎంచుకున్న కోర్సు లేదా దాని PDFల గురించి అడగండి. నిర్దిష్ట సమాధానం కోసం పాఠాన్ని ఎంచుకోండి.' : 'ప్రశ్నలు అడగడానికి ఒక కోర్సులో చేరండి.'
                  : canAsk ? 'Ask about the selected course and its published PDFs. Choose a lesson to focus the answer.' : 'Enroll in a course to start asking questions.'}
            </p>
            <div className="tutor-starters">
              {starters.map(s => (
                <button key={s} type="button" className="button secondary" disabled={busy || !canAsk} onClick={() => void ask(s)}>
                  {s}
                </button>
              ))}
            </div>
          </div>
        ) : (
          <>
            {(threadId !== '__new__' ? activeThread?.messages ?? [] : []).map(msg => (
              <div key={msg.id} className={'tutor-msg tutor-msg-' + msg.role}>
                <div className="tutor-msg-meta">
                  <strong>{msg.role === 'user' ? 'You' : 'AI Tutor'}</strong>
                  {msg.provider && msg.role === 'assistant' && <small>{msg.provider}</small>}
                  {msg.role === 'assistant' && <button type="button" className="icon-button copy-response" aria-label="Copy response" title={copied === msg.id ? 'Response copied' : 'Copy response'} onClick={() => void navigator.clipboard.writeText(msg.text).then(() => setCopied(msg.id)).catch(() => setError('Select the response text to copy it.'))}>{copied === msg.id ? <CheckCircle2 size={15} /> : <Copy size={15} />}</button>}
                </div>
                {msg.role === 'assistant'
                  ? <TutorVoiceReply id={msg.id} content={msg.text} language={msg.language === 'te' || msg.language === 'en' ? msg.language : language} speech={speech} />
                  : <RichRenderer content={msg.text} language={msg.language === 'te' || msg.language === 'en' ? msg.language : language} />}
                {msg.citations && msg.citations.length > 0 && (
                  <div className="tutor-citations">
                    {msg.citations.map((c, idx) => (
                      <span className="tag" key={idx}>{c.source}</span>
                    ))}
                  </div>
                )}
              </div>
            ))}
            {pendingReply && (
              <>
                <div className="tutor-msg tutor-msg-user">
                  <strong>You</strong>
                  <p>{pendingReply.question}</p>
                </div>
                <div className="tutor-msg tutor-msg-assistant">
                  <strong>AI Tutor</strong>
                  {pendingReply.answer ? (
                    <TutorVoiceReply id="pending-reply" content={pendingReply.answer} language={pendingReply.language} speech={speech} />
                  ) : (
                    <p className="muted tutor-thinking" role="status"><span className="typing-dots" aria-hidden="true"><i /><i /><i /></span>Searching published course materials…</p>
                  )}
                </div>
              </>
            )}
          </>
        )}
      </div>

      <Status error={error} />

      <form
        className="tutor-input-row"
        onSubmit={e => {
          e.preventDefault();
          void ask();
        }}
      >
        <input
          aria-label="Tutor question"
          value={question}
          onChange={e => setQuestion(e.target.value)}
          placeholder={resolvedLesson
            ? language === 'te' ? 'ఈ పాఠం గురించి మీ సందేహం అడగండి…' : 'Ask a question about this lesson…'
            : language === 'te' ? 'ఈ కోర్సు లేదా PDF గురించి అడగండి…' : 'Ask about this course or its PDFs…'}
          maxLength={1800}
          disabled={busy || !canAsk}
        />
        <button type="submit" className="button primary" disabled={busy || !canAsk || question.trim().length < 2}>
          <Send size={16} /> Send
        </button>
      </form>
    </aside>
  );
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
