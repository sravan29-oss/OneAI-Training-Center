import { useEffect, useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { CheckCircle2, Eye, Loader2, Play, RefreshCw, Rocket, Settings, Sparkles, Trash2, X, XCircle } from 'lucide-react';
import {
  formatDate,
  send,
  useAction,
  useData,
  type AdminAssessmentItem,
  type AutoAssessmentConfigItem,
  type ContentProcessingJobItem,
  type LessonSummary,
} from './api';
import { Data, Empty, Feedback, Meter, Status } from './ui';

const ACTIVE_JOB_STATUSES = new Set(['PENDING', 'PROCESSING', 'EXTRACTING', 'GENERATING', 'VALIDATING']);

const jobStatusLabel: Record<string, string> = {
  PENDING: 'Pending',
  PROCESSING: 'Processing',
  EXTRACTING: 'Processing · Extracting content',
  GENERATING: 'Processing · AI analyzing lesson',
  VALIDATING: 'Processing · Validating questions',
  READY: 'Generated',
  FAILED: 'Failed',
  AWAITING_TRANSCRIPT: 'Awaiting transcript',
  CANCELLED: 'Cancelled',
};

const questionTypeLabels: Record<string, string> = {
  MCQ: 'Multiple Choice',
  TRUE_FALSE: 'True / False',
  FILL_BLANK: 'Fill in the blank',
  SHORT_ANSWER: 'Short answer',
  SCENARIO: 'Scenario-based',
  CONCEPTUAL: 'Conceptual',
  PRACTICAL: 'Practical',
  CODING: 'Coding challenge',
};

function JobPipelineSteps({ status }: { status: string }) {
  const stages = [
    { key: 'PENDING', label: 'Pending' },
    { key: 'EXTRACTING', label: 'Extracting content' },
    { key: 'GENERATING', label: 'Processing AI' },
    { key: 'VALIDATING', label: 'Validating questions' },
    {
      key: 'READY',
      label: status === 'FAILED' ? 'Failed' : status === 'AWAITING_TRANSCRIPT' ? 'Awaiting transcript' : 'Generated',
    },
  ];
  const order = ['PENDING', 'PROCESSING', 'EXTRACTING', 'GENERATING', 'VALIDATING', 'READY'];
  const currentIdx = Math.max(0, order.indexOf(status));
  return (
    <div className="actions" aria-label="Assessment generation stages">
      {stages.map((s, idx) => {
        const mappedOrderIdx = idx === 0 ? 0 : idx + 1;
        const done = status === 'READY' || (status !== 'FAILED' && status !== 'CANCELLED' && currentIdx > mappedOrderIdx);
        const active = status === s.key || (status === 'PROCESSING' && idx === 1) || (status === 'FAILED' && idx === stages.length - 1);
        return (
          <span
            key={s.key}
            className="tag"
            style={{
              opacity: done || active ? 1 : 0.45,
              borderColor: status === 'FAILED' && idx === stages.length - 1 ? '#dc2626' : done ? '#16a34a' : undefined,
            }}
          >
            {s.label}
          </span>
        );
      })}
    </div>
  );
}

export function JobStatusCard({
  job,
  admin,
  onDone,
  onPreviewAssessment,
}: {
  job: ContentProcessingJobItem;
  admin: boolean;
  onDone: () => void;
  onPreviewAssessment?: (assessmentId: string) => void;
}) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const isActive = ACTIVE_JOB_STATUSES.has(job.status);

  const retry = async () => {
    setBusy(true);
    setError('');
    try {
      await send('/studio/assessment-jobs/' + encodeURIComponent(job.id) + '/retry', 'POST');
      onDone();
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  };

  const cancel = async () => {
    setBusy(true);
    setError('');
    try {
      await send('/studio/assessment-jobs/' + encodeURIComponent(job.id) + '/cancel', 'POST');
      onDone();
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  };

  return (
    <article className="card stack">
      <div className="list-row">
        <div>
          <div className="actions">
            <strong>{job.lesson ? `Day ${job.lesson.day} · ${job.lesson.title}` : job.sourceName}</strong>
            <span className="tag">{jobStatusLabel[job.status] ?? job.status}</span>
            <small>{job.sourceKind} · {job.sourceName}</small>
          </div>
          <small>
            {job.stageMessage}
            {job.durationMs != null ? ` · ${(job.durationMs / 1000).toFixed(1)}s` : ''}
            {job.retryCount > 0 ? ` · Retries: ${job.retryCount}` : ''}
            {' · ' + formatDate(job.createdAt)}
          </small>
        </div>
        <div className="actions">
          {job.assessmentId && onPreviewAssessment && (
            <button type="button" className="button secondary" onClick={() => onPreviewAssessment(job.assessmentId!)}>
              <Eye size={14} /> View assessment {job.assessment?.revision ? `v${job.assessment.revision}` : ''}
            </button>
          )}
          {admin && (job.status === 'FAILED' || job.status === 'CANCELLED' || job.status === 'AWAITING_TRANSCRIPT') && (
            <button type="button" className="button primary" disabled={busy} onClick={() => void retry()}>
              <RefreshCw size={14} /> Retry processing
            </button>
          )}
          {admin && isActive && (
            <button type="button" className="button secondary" disabled={busy} onClick={() => void cancel()}>
              Cancel
            </button>
          )}
        </div>
      </div>

      <JobPipelineSteps status={job.status} />
      {isActive && <Meter value={job.progress} />}
      {job.errorMessage && <Status error={job.errorMessage} />}
      {Boolean(job.limitations?.length) && (
        <small className="muted">Notes: {job.limitations!.join(' · ')}</small>
      )}
      <Status error={error} />
    </article>
  );
}

export function AssessmentPreviewModal({
  assessment,
  onClose,
}: {
  assessment: AdminAssessmentItem;
  onClose: () => void;
}) {
  return (
    <div className="modal-backdrop" role="dialog" aria-modal="true" aria-label={'Preview ' + assessment.title}>
      <div className="modal-sheet card stack">
        <div className="list-row">
          <div>
            <h2>{assessment.title}</h2>
            <small>
              Version v{assessment.revision} · {assessment.generationSource} · {assessment.language}
              {' · '}{assessment.questions.length} questions · {assessment.totalMarks} marks
              {' · '}{Math.ceil(assessment.durationSeconds / 60)} min · Pass {assessment.passPercent}%
            </small>
          </div>
          <button type="button" className="icon-button" aria-label="Close preview" onClick={onClose}>
            <X size={18} />
          </button>
        </div>

        {Boolean(assessment.learningObjectives?.length) && (
          <div className="card">
            <strong>Identified Learning Objectives</strong>
            <ul>
              {assessment.learningObjectives!.map((obj, idx) => <li key={idx}>{obj}</li>)}
            </ul>
          </div>
        )}
        {assessment.preparedLesson && <div className="stack">
          <h3>Generated lesson</h3>
          <p>{assessment.preparedLesson.overview}</p>
          {assessment.preparedLesson.sections.map((section, index) => <article className="card" key={index}>
            <h4>{section.title}</h4>
            <p>{section.explanation}</p>
            <ul>{section.sourceReferences.map(reference => <li key={reference}>{reference}</li>)}</ul>
          </article>)}
        </div>}

        <div className="stack">
          {assessment.questions.map((q, idx) => (
            <article className="card stack" key={q.id}>
              <div className="list-row">
                <div className="actions">
                  <strong>Q{idx + 1}.</strong>
                  <span className="tag">{questionTypeLabels[q.questionType ?? 'MCQ'] ?? q.questionType}</span>
                  <span className="tag">{q.difficulty ?? 'FOUNDATION'}</span>
                  <span className="tag">{q.marks ?? 1} mark(s)</span>
                  {q.topic && <small>{q.topic}</small>}
                </div>
                {q.sourceReference && <small className="muted">Source: {q.sourceReference}</small>}
              </div>
              <p><strong>{q.text}</strong></p>

              {q.codingSpec && (
                <div className="card stack">
                  <small><strong>Coding Challenge ({q.codingSpec.language})</strong></small>
                  <p>{q.codingSpec.problemStatement}</p>
                  <small><strong>Sample Input:</strong> {q.codingSpec.expectedInput} · <strong>Expected Output:</strong> {q.codingSpec.expectedOutput}</small>
                  {q.codingSpec.constraints && <small><strong>Constraints:</strong> {q.codingSpec.constraints}</small>}
                </div>
              )}

              {q.options.length > 0 ? (
                <ul>
                  {q.options.map(opt => (
                    <li key={opt.id}>
                      {opt.text} {opt.correct && <strong className="status-inline-ok"> · Correct answer</strong>}
                    </li>
                  ))}
                </ul>
              ) : (
                <div className="stack">
                  {q.correctAnswerText && <p><strong>Expected Answer:</strong> {q.correctAnswerText}</p>}
                  {q.rubric && <p><strong>Marking Rubric:</strong> {q.rubric}</p>}
                </div>
              )}

              {q.explanation && <small><strong>Explanation:</strong> {q.explanation}</small>}
            </article>
          ))}
        </div>
      </div>
    </div>
  );
}

export function LessonAutoAssessmentPanel({
  lessonId,
  admin,
  courseId,
}: {
  lessonId?: string;
  admin: boolean;
  courseId?: string;
}) {
  const cache = useQueryClient();
  const [previewAssessment, setPreviewAssessment] = useState<AdminAssessmentItem | null>(null);
  const [busyId, setBusyId] = useState('');
  const [languageMode, setLanguageMode] = useState<'auto' | 'English' | 'Telugu' | 'Tenglish'>('auto');
  const [error, setError] = useState('');
  const [message, setMessage] = useState('');

  const jobsPath = lessonId
    ? '/studio/lessons/' + encodeURIComponent(lessonId) + '/assessment-jobs'
    : '/studio/assessments/jobs/list' + (courseId ? '?courseId=' + encodeURIComponent(courseId) : '');
  const assessmentsPath = lessonId
    ? '/studio/lessons/' + encodeURIComponent(lessonId) + '/assessments'
    : '/studio/assessments' + (courseId ? '?courseId=' + encodeURIComponent(courseId) + '&includeArchived=true' : '?includeArchived=true');

  const jobsQuery = useData<ContentProcessingJobItem[]>(jobsPath, true, query => {
    const items = query.state.data;
    return items?.some(j => ACTIVE_JOB_STATUSES.has(j.status)) ? 2500 : false;
  });
  const assessmentsQuery = useData<AdminAssessmentItem[]>(assessmentsPath);
  useEffect(() => {
    if (jobsQuery.data) void cache.invalidateQueries({ queryKey: [assessmentsPath], exact: true });
  }, [assessmentsPath, cache, jobsQuery.data]);

  const refreshAll = () => {
    void cache.invalidateQueries({ queryKey: [jobsPath] });
    void cache.invalidateQueries({ queryKey: [assessmentsPath] });
    void cache.invalidateQueries();
  };

  const triggerGenerate = async (targetLessonId: string, regenerate: boolean) => {
    setBusyId(targetLessonId);
    setError('');
    setMessage('');
    try {
      const res = await send<{ deduplicated?: boolean; job?: ContentProcessingJobItem }>(
        '/studio/lessons/' + encodeURIComponent(targetLessonId) + '/assessments/' + (regenerate ? 'regenerate' : 'generate'),
        'POST',
        { policy: { languageMode } },
      );
      setMessage(res.deduplicated ? 'Existing validated assessment matches current lesson content.' : 'Started AI assessment generation.');
      refreshAll();
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusyId('');
    }
  };

  const publishToggle = async (item: AdminAssessmentItem) => {
    setBusyId(item.id);
    setError('');
    setMessage('');
    try {
      await send('/studio/assessments/' + encodeURIComponent(item.id) + '/' + (item.isPublished ? 'unpublish' : 'publish'), 'POST');
      setMessage(item.isPublished ? 'Assessment unpublished.' : 'Assessment published to students.');
      refreshAll();
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusyId('');
    }
  };

  const deleteAssessment = async (item: AdminAssessmentItem) => {
    if (!window.confirm(`Delete unpublished assessment "${item.title}"?`)) return;
    setBusyId(item.id);
    setError('');
    setMessage('');
    try {
      await send('/studio/assessments/' + encodeURIComponent(item.id), 'DELETE');
      setMessage('Unpublished assessment deleted.');
      refreshAll();
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusyId('');
    }
  };

  const openPreviewById = async (id: string) => {
    const loaded = assessmentsQuery.data?.find(a => a.id === id);
    if (loaded) {
      setPreviewAssessment(loaded);
      return;
    }
    try {
      setPreviewAssessment(await send<AdminAssessmentItem>('/studio/assessments/' + encodeURIComponent(id), 'GET'));
    } catch (err) {
      setError((err as Error).message);
    }
  };

  return (
    <details className="card expandable" open>
      <summary>
        <Sparkles size={16} /> AI Automatic Assessment Pipeline &amp; Generated Quizzes ({assessmentsQuery.data?.filter(a => !a.archivedAt).length ?? 0})
      </summary>

      <div className="stack spaced">
        {admin && lessonId && (
          <div className="actions">
            <label className="inline-label">
              Generation language
              <select value={languageMode} onChange={e => setLanguageMode(e.target.value as 'auto' | 'English' | 'Telugu' | 'Tenglish')}>
                <option value="auto">Auto (match lesson)</option>
                <option value="English">English</option>
                <option value="Telugu">Telugu</option>
                <option value="Tenglish">Tenglish</option>
              </select>
            </label>
            <button type="button" className="button primary" disabled={busyId === lessonId} onClick={() => void triggerGenerate(lessonId, false)}>
              {busyId === lessonId ? <Loader2 size={15} /> : <Sparkles size={15} />} Generate from lesson content
            </button>
            <button type="button" className="button secondary" disabled={busyId === lessonId} onClick={() => void triggerGenerate(lessonId, true)}>
              <RefreshCw size={15} /> Regenerate new version
            </button>
          </div>
        )}

        <Status error={error} message={message} />

        <Data query={jobsQuery}>
          {jobs => jobs.length > 0 ? (
            <div className="stack">
              <strong>Processing Jobs</strong>
              {jobs.slice(0, 6).map(job => (
                <JobStatusCard
                  key={job.id}
                  job={job}
                  admin={admin}
                  onDone={refreshAll}
                  onPreviewAssessment={id => void openPreviewById(id)}
                />
              ))}
            </div>
          ) : null}
        </Data>

        <Data query={assessmentsQuery}>
          {items => items.length ? (
            <div className="stack">
              <strong>Generated &amp; Lesson Assessments</strong>
              {items.map(item => {
                const attempts = item._count?.attempts ?? 0;
                const archived = Boolean(item.archivedAt);
                return (
                  <article className="card" key={item.id}>
                    <div className="list-row">
                      <div>
                        <div className="actions">
                          <strong>{item.title}</strong>
                          <span className="tag">v{item.revision}</span>
                          <span className="tag">{item.generationSource}</span>
                          <span className="tag">{archived ? 'Archived version' : item.isPublished ? 'Published' : item.status === 'READY' ? 'Validated draft' : 'Draft'}</span>
                        </div>
                        <small>
                          {item.lesson ? `Day ${item.lesson.day} · ${item.lesson.title} · ` : ''}
                          {item.questions.length} questions · {item.totalMarks} marks · {Math.ceil(item.durationSeconds / 60)} min · Pass {item.passPercent}%
                          {' · '}{attempts} student attempt(s)
                        </small>
                      </div>
                      <div className="actions">
                        <button type="button" className="button secondary" onClick={() => setPreviewAssessment(item)}>
                          <Eye size={14} /> Preview questions
                        </button>
                        {attempts > 0 && (
                          <AssessmentSubmissionsDrawer assessmentId={item.id} />
                        )}
                        {admin && !archived && (item.generationSource !== 'AI_DAY' || item.isPublished) && (
                          <button
                            type="button"
                            className={item.isPublished ? 'button secondary' : 'button primary'}
                            disabled={busyId === item.id || item.status !== 'READY'}
                            onClick={() => void publishToggle(item)}
                          >
                            {item.isPublished ? <XCircle size={14} /> : <Rocket size={14} />}
                            {item.isPublished ? ' Unpublish' : ' Publish assessment'}
                          </button>
                        )}
                        {admin && !archived && !item.isPublished && item.generationSource === 'AI_DAY' && <small>Publish through the course generation plan.</small>}
                        {admin && !item.isPublished && attempts === 0 && (
                          <button
                            type="button"
                            className="button secondary"
                            disabled={busyId === item.id}
                            onClick={() => void deleteAssessment(item)}
                          >
                            <Trash2 size={14} /> Delete
                          </button>
                        )}
                      </div>
                    </div>
                  </article>
                );
              })}
            </div>
          ) : <Empty>Upload a PDF, document, slide deck, image, video, or save lesson content to automatically generate assessments.</Empty>}
        </Data>
      </div>

      {previewAssessment && (
        <AssessmentPreviewModal assessment={previewAssessment} onClose={() => setPreviewAssessment(null)} />
      )}
    </details>
  );
}

function AssessmentSubmissionsDrawer({ assessmentId }: { assessmentId: string }) {
  const cache = useQueryClient();
  const [open, setOpen] = useState(false);
  const query = useData<{
    quiz: { id: string; title: string; totalMarks: number; passPercent: number };
    attempts: {
      id: string;
      number: number;
      score: number | null;
      earnedMarks: number;
      totalMarks: number;
      passed: boolean | null;
      gradingStatus: string;
      student: { user: { id: string; name: string; email: string } };
      answers: {
        questionId: string;
        textAnswer: string;
        marksAwarded: number | null;
        feedback: string;
        option: { text: string; correct: boolean } | null;
        question: { id: string; position: number; questionType: string; text: string; marks: number; rubric: string; correctAnswerText: string };
      }[];
    }[];
  }>('/studio/assessments/' + encodeURIComponent(assessmentId) + '/submissions', open);
  const [savingKey, setSavingKey] = useState('');
  const [error, setError] = useState('');

  const gradeAnswer = async (attemptId: string, questionId: string, marksAwarded: number, feedback: string) => {
    const key = attemptId + ':' + questionId;
    setSavingKey(key);
    setError('');
    try {
      await send('/studio/quiz-answers/' + encodeURIComponent(attemptId) + '/' + encodeURIComponent(questionId), 'PATCH', {
        marksAwarded,
        feedback,
      });
      void cache.invalidateQueries();
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setSavingKey('');
    }
  };

  return (
    <details className="expandable" onToggle={e => setOpen(e.currentTarget.open)}>
      <summary className="button secondary">Review attempts</summary>
      {open && (
        <div className="stack spaced">
          <Status error={error} />
          <Data query={query}>
            {data => data.attempts.length ? (
              <div className="stack">
                {data.attempts.map(att => (
                  <article className="card stack" key={att.id}>
                    <div className="list-row">
                      <strong>{att.student.user.name} · Attempt #{att.number}</strong>
                      <span className="tag">{att.score ?? 0}% ({att.earnedMarks}/{att.totalMarks}) · {att.gradingStatus}</span>
                    </div>
                    {att.answers
                      .filter(a => ['SHORT_ANSWER', 'CODING'].includes(a.question.questionType))
                      .map(a => (
                        <form
                          key={a.questionId}
                          className="card stack"
                          onSubmit={e => {
                            e.preventDefault();
                            const fd = new FormData(e.currentTarget);
                            void gradeAnswer(att.id, a.questionId, Number(fd.get('marksAwarded')), String(fd.get('feedback') ?? ''));
                          }}
                        >
                          <strong>Q{a.question.position}. {a.question.text}</strong>
                          <p><strong>Student Response:</strong> {a.textAnswer || '(empty)'}</p>
                          {a.question.rubric && <small><strong>Rubric:</strong> {a.question.rubric}</small>}
                          <div className="editor-columns">
                            <label>
                              Award marks (max {a.question.marks})
                              <input name="marksAwarded" type="number" min={0} max={a.question.marks} defaultValue={a.marksAwarded ?? 0} required />
                            </label>
                            <label>
                              Instructor feedback
                              <input name="feedback" defaultValue={a.feedback} placeholder="Evaluation feedback…" />
                            </label>
                          </div>
                          <button className="button primary" disabled={savingKey === att.id + ':' + a.questionId}>Save grade</button>
                        </form>
                      ))}
                  </article>
                ))}
              </div>
            ) : <Empty>No submitted student attempts yet.</Empty>}
          </Data>
        </div>
      )}
    </details>
  );
}

export function AdminAssessmentQuickGenerator({ lessons, admin }: { lessons: LessonSummary[]; admin: boolean }) {
  const cache = useQueryClient();
  const [lessonId, setLessonId] = useState(lessons[0]?.id ?? '');
  const [languageMode, setLanguageMode] = useState<'auto' | 'English' | 'Telugu' | 'Tenglish'>('auto');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [message, setMessage] = useState('');

  if (!admin) return null;
  const activeLessonId = lessons.some(l => l.id === lessonId) ? lessonId : (lessons[0]?.id ?? '');

  const generateNow = async (regenerate: boolean) => {
    if (!activeLessonId) return;
    setBusy(true);
    setError('');
    setMessage('');
    try {
      const res = await send<{ deduplicated?: boolean }>(
        '/studio/lessons/' + encodeURIComponent(activeLessonId) + '/assessments/' + (regenerate ? 'regenerate' : 'generate'),
        'POST',
        { policy: { languageMode } },
      );
      setMessage(res.deduplicated ? 'Matched existing ready assessment for unchanged lesson content.' : 'Queued automatic AI assessment generation.');
      void cache.invalidateQueries();
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="stack">
      <div className="card stack">
        <div className="actions">
          <Sparkles size={18} />
          <div>
            <strong>Generate from an existing lesson</strong>
            <small>Select any lesson with uploaded files or text content to generate or regenerate a validated assessment automatically.</small>
          </div>
        </div>
        {lessons.length ? (
          <div className="editor-columns">
            <label>
              Target lesson
              <select value={activeLessonId} onChange={e => setLessonId(e.target.value)}>
                {lessons.map(l => <option key={l.id} value={l.id}>Day {l.day} · {l.title}</option>)}
              </select>
            </label>
            <label>
              Target language
              <select value={languageMode} onChange={e => setLanguageMode(e.target.value as 'auto' | 'English' | 'Telugu' | 'Tenglish')}>
                <option value="auto">Auto (match lesson)</option>
                <option value="English">English</option>
                <option value="Telugu">Telugu</option>
                <option value="Tenglish">Tenglish</option>
              </select>
            </label>
          </div>
        ) : <Empty>Create a lesson first to generate assessments.</Empty>}
        {lessons.length > 0 && (
          <div className="actions">
            <button type="button" className="button primary" disabled={!lessonId || busy} onClick={() => void generateNow(false)}>
              <Play size={14} /> Generate assessment
            </button>
            <button type="button" className="button secondary" disabled={!lessonId || busy} onClick={() => void generateNow(true)}>
              <RefreshCw size={14} /> Regenerate new version
            </button>
          </div>
        )}
        <Status error={error} message={message} />
      </div>

    </div>
  );
}

export function AutoAssessmentSettingsPanel() {
  const query = useData<AutoAssessmentConfigItem>('/staff/settings/auto-assessment');
  const action = useAction();

  return (
    <section className="card stack spaced">
      <div className="actions">
        <Settings size={18} />
        <div>
          <h2>Automatic AI Assessment Settings</h2>
          <small>Control automatic generation on content uploads, publishing workflow mode, and default question distribution.</small>
        </div>
      </div>
      <Data query={query}>
        {cfg => (
          <form
            className="form"
            onSubmit={event => {
              event.preventDefault();
              const d = new FormData(event.currentTarget);
              action.run({
                path: '/staff/settings/auto-assessment',
                method: 'PUT',
                data: {
                  enabled: d.get('enabled') === 'on',
                  publishMode: d.get('publishMode') === 'ADMIN_REVIEW' ? 'ADMIN_REVIEW' : 'AUTO_PUBLISH',
                  policy: {
                    timeLimitMinutes: Number(d.get('timeLimitMinutes') || 10),
                    passPercent: Number(d.get('passPercent') || 70),
                    maxAttempts: Number(d.get('maxAttempts') || 3),
                    requiredForCertification: d.get('requiredForCertification') === 'on',
                    languageMode: String(d.get('languageMode') || 'auto'),
                    mcqCount: Number(d.get('mcqCount') ?? 10),
                    trueFalseCount: Number(d.get('trueFalseCount') ?? 0),
                    fillBlankCount: Number(d.get('fillBlankCount') ?? 0),
                    shortAnswerCount: Number(d.get('shortAnswerCount') ?? 0),
                    scenarioCount: Number(d.get('scenarioCount') ?? 0),
                    includeCodingWhenRelevant: d.get('includeCodingWhenRelevant') === 'on',
                  },
                },
              });
            }}
          >
            <label className="radio">
              <input type="checkbox" name="enabled" defaultChecked={cfg.enabled} />
              Enable automatic AI assessment generation when content is uploaded or saved
            </label>
            <label>
              Publishing mode after validation
              <select name="publishMode" defaultValue={cfg.publishMode}>
                <option value="AUTO_PUBLISH">Automatic publishing after validation (Recommended default)</option>
                <option value="ADMIN_REVIEW">Admin review required before publishing</option>
              </select>
            </label>
            <div className="editor-columns">
              <label>Default time limit (minutes)<input type="number" name="timeLimitMinutes" min={1} max={240} defaultValue={cfg.policy.timeLimitMinutes} /></label>
              <label>Default pass percentage (%)<input type="number" name="passPercent" min={1} max={100} defaultValue={cfg.policy.passPercent} /></label>
              <label>Default max attempts<input type="number" name="maxAttempts" min={1} max={20} defaultValue={cfg.policy.maxAttempts} /></label>
              <label>
                Default language mode
                <select name="languageMode" defaultValue={cfg.policy.languageMode}>
                  <option value="auto">Auto-detect from lesson</option>
                  <option value="English">English</option>
                  <option value="Telugu">Telugu</option>
                  <option value="Tenglish">Tenglish</option>
                </select>
              </label>
            </div>
            <div className="editor-columns">
              <label>Target MCQs<input type="number" name="mcqCount" min={0} max={30} defaultValue={cfg.policy.mcqCount} /></label>
              <label>Target True/False<input type="number" name="trueFalseCount" min={0} max={20} defaultValue={cfg.policy.trueFalseCount} /></label>
              <label>Target Fill-in-blanks<input type="number" name="fillBlankCount" min={0} max={20} defaultValue={cfg.policy.fillBlankCount} /></label>
              <label>Target Short-answer<input type="number" name="shortAnswerCount" min={0} max={15} defaultValue={cfg.policy.shortAnswerCount} /></label>
              <label>Target Scenario-based<input type="number" name="scenarioCount" min={0} max={15} defaultValue={cfg.policy.scenarioCount} /></label>
            </div>
            <div className="actions">
              <label className="radio"><input type="checkbox" name="requiredForCertification" defaultChecked={cfg.policy.requiredForCertification} /> Required for course certification by default</label>
              <label className="radio"><input type="checkbox" name="includeCodingWhenRelevant" defaultChecked={cfg.policy.includeCodingWhenRelevant} /> Include coding challenges for programming lessons</label>
            </div>
            <button className="button primary" disabled={action.pending}>
              <CheckCircle2 size={15} /> Save assessment automation settings
            </button>
            <Feedback action={action} />
          </form>
        )}
      </Data>
    </section>
  );
}
