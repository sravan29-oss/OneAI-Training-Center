import { useState, type FormEvent } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { dayLearningPolicySchema, dayMaterialSchema, type DayLearningPolicy, type DayMaterial, type PreparedLesson } from '../shared/day-learning';
import { send, uploadWithProgress, useData, type AdminAssessmentItem, type Course } from './api';
import { AssessmentPreviewModal } from './assessments-admin';
import { Data, Status } from './ui';

type DayRow = {
  id: string;
  day: number;
  title: string;
  visible: boolean;
  canPublish: boolean;
  dayLearningMaterial: DayMaterial;
  files: { id: string; title: string; name: string; mime: string; published: boolean }[];
  processingJobs: {
    id: string; status: string; progress: number; errorMessage?: string; stageMessage: string; assessmentId?: string;
    assessment?: { isPublished: boolean; preparedLesson: PreparedLesson };
  }[];
};
type Setup = { duration: number; dayLearningPolicy: DayLearningPolicy | null; existingLessons: number; days: DayRow[]; canPublish: boolean };
type DraftDay = { title: string; material: DayMaterial; files: File[] };
const blankDay = (): DraftDay => ({ title: '', material: dayMaterialSchema.parse({}), files: [] });
const working = new Set(['PENDING', 'PROCESSING', 'EXTRACTING', 'GENERATING', 'VALIDATING']);
const statusLabels: Record<string, string> = {
  PENDING: 'Queued', PROCESSING: 'Processing', EXTRACTING: 'Extracting materials', GENERATING: 'Generating lesson and assessment',
  VALIDATING: 'Validating', READY: 'Ready for review', FAILED: 'Failed', CANCELLED: 'Cancelled', AWAITING_TRANSCRIPT: 'Transcript required',
};

export function DayLearningSetupPanel({ course, admin }: { course: Course; admin: boolean }) {
  const [open, setOpen] = useState(false);
  const path = '/studio/courses/' + course.id + '/day-learning';
  const query = useData<Setup>(path, open, current => current.state.data?.days.some(day => working.has(day.processingJobs[0]?.status)) ? 2500 : false);
  return <details className="card expandable" open={open} onToggle={event => setOpen(event.currentTarget.open)}>
    <summary>Day-wise AI course setup</summary>
    {open && <Data query={query}>{setup => setup.days.some(day => day.dayLearningMaterial.generationKey)
      ? <p>Review and publish uploaded material plans in Assessments.</p>
      : setup.existingLessons > 0 && !setup.dayLearningPolicy
      ? <p>This course uses individually authored lessons. Day-wise AI setup is available for courses without existing lessons.</p>
      : <DaySetupForm key={course.id} path={path} setup={setup} admin={admin} />}</Data>}
  </details>;
}

const numericFields = [
  { key: 'passPercent', label: 'Passing percentage', min: 1, max: 100 },
  { key: 'questionCount', label: 'Questions per assessment', min: 2, max: 25 },
  { key: 'maxAttempts', label: 'Attempts before staff reset', min: 1, max: 20 },
  { key: 'timeLimitMinutes', label: 'Assessment minutes', min: 1, max: 120 },
  { key: 'pdfMinPages', label: 'Required pages per PDF', min: 0, max: 20 },
  { key: 'videoMinPercent', label: 'Required video playback (%)', min: 0, max: 100 },
] as const;

function DaySetupForm({ path, setup, admin }: { path: string; setup: Setup; admin: boolean }) {
  const cache = useQueryClient();
  const [policy, setPolicy] = useState(() => setup.dayLearningPolicy ?? dayLearningPolicySchema.parse({}));
  const [days, setDays] = useState<DraftDay[]>(() => setup.days.length
    ? setup.days.map(day => ({ title: day.title, material: day.dayLearningMaterial, files: [] }))
    : [blankDay()]);
  const [busy, setBusy] = useState(false);
  const [status, setStatus] = useState('');
  const [error, setError] = useState('');
  const [activeUpload, setActiveUpload] = useState('');
  const [preview, setPreview] = useState<AdminAssessmentItem | null>(null);
  const [editing, setEditing] = useState(false);
  const [uploadRevision, setUploadRevision] = useState(0);

  function updateDay(index: number, update: Partial<DraftDay>) {
    setDays(current => current.map((day, position) => position === index ? { ...day, ...update } : day));
  }

  async function run(work: () => Promise<void>, message = '') {
    setBusy(true);
    setError('');
    setStatus('');
    try {
      await work();
      setStatus(message);
    } catch (failure) {
      setError((failure as Error).message);
    } finally {
      setBusy(false);
      setActiveUpload('');
      void cache.invalidateQueries();
    }
  }

  function save(event: FormEvent) {
    event.preventDefault();
    void run(async () => {
      const config = { policy, days: days.map(({ title, material }) => ({
        title, material: { ...material, videos: material.videos.filter(video => video.url.trim()) },
      })) };
      const hasUploads = days.some(day => day.files.length);
      const saved = await send<{ id: string }[]>(path, 'PUT', { ...config, deferGeneration: hasUploads });
      try {
        for (const [index, day] of days.entries()) {
          for (const file of day.files) {
            const form = new FormData();
            form.set('file', file);
            form.set('deferGeneration', 'true');
            await uploadWithProgress('/studio/lessons/' + saved[index].id + '/files', form,
              percent => setActiveUpload(`Day ${index + 1} · ${file.name} · ${Math.round(percent)}%`));
          }
        }
      } finally {
        if (hasUploads) await send(path, 'PUT', config);
      }
      setDays(current => current.map(day => ({ ...day, files: [] })));
      setUploadRevision(revision => revision + 1);
    }, 'Materials saved. Check each day for generation progress.');
  }

  return <div className="stack spaced">
    <form className="form" onSubmit={save}>
      <fieldset className="stack" disabled={busy}>
        <legend>Assessment and completion requirements</legend>
        <div className="actions">
          {numericFields.map(field => <label key={field.key}>{field.label}
            <input type="number" min={field.min} max={field.max} required value={policy[field.key]}
              onChange={event => setPolicy({ ...policy, [field.key]: Number(event.target.value) })} />
          </label>)}
        </div>
        <label className="radio"><input type="checkbox" checked={policy.revealExplanations}
          onChange={event => setPolicy({ ...policy, revealExplanations: event.target.checked })} /> Show explanations after passing or exhausting attempts</label>
      </fieldset>
      {days.map((day, index) => {
        const saved = setup.days[index];
        return <fieldset className="card stack" key={index} disabled={busy}>
          <legend>Day {index + 1}</legend>
          <label>Title<input required maxLength={180} value={day.title} onChange={event => updateDay(index, { title: event.target.value })} /></label>
          <label>Description<textarea rows={2} value={day.material.description}
            onChange={event => updateDay(index, { material: { ...day.material, description: event.target.value } })} /></label>
          <div className="actions">
            <label>Learning objectives<textarea rows={2} value={day.material.objectives}
              onChange={event => updateDay(index, { material: { ...day.material, objectives: event.target.value } })} /></label>
            <label>Key topics<textarea rows={2} value={day.material.topics}
              onChange={event => updateDay(index, { material: { ...day.material, topics: event.target.value } })} /></label>
            <label>Estimated minutes<input type="number" min={1} max={600} required value={day.material.minutes}
              onChange={event => updateDay(index, { material: { ...day.material, minutes: Number(event.target.value) } })} /></label>
          </div>
          {day.material.videos.map((video, videoIndex) => <div className="stack" key={videoIndex}>
            <label>Video URL<input type="url" value={video.url} onChange={event => updateDay(index, {
              material: { ...day.material, videos: day.material.videos.map((item, i) => i === videoIndex ? { ...item, url: event.target.value } : item) },
            })} /></label>
            <label>Video transcript or captions<textarea rows={3} value={video.transcript} onChange={event => updateDay(index, {
              material: { ...day.material, videos: day.material.videos.map((item, i) => i === videoIndex ? { ...item, transcript: event.target.value } : item) },
            })} /></label>
            <button type="button" className="button secondary" onClick={() => updateDay(index, {
              material: { ...day.material, videos: day.material.videos.filter((_, i) => i !== videoIndex) },
            })}>Remove video URL</button>
          </div>)}
          {day.material.videos.length < 5 && <button type="button" className="button secondary" onClick={() => updateDay(index, {
            material: { ...day.material, videos: [...day.material.videos, { url: '', transcript: '' }] },
          })}>Add video URL</button>}
          <label>Upload PDFs, videos, images, or documents
            <input key={uploadRevision} type="file" multiple accept=".pdf,.mp4,.webm,.png,.jpg,.jpeg,.webp,.docx,.pptx,.txt,.md,.csv"
              onChange={event => updateDay(index, { files: Array.from(event.target.files ?? []) })} />
          </label>
          {saved?.files.map(file => <div key={file.id} className="actions">
            <small>{file.title || file.name}{!file.published && ' (hidden)'}</small>
            <button type="button" className="button secondary" onClick={() => void run(async () => {
              await send('/studio/files/' + file.id, 'PATCH', { published: !file.published });
            })}>{file.published ? 'Hide file' : 'Restore file'}</button>
          </div>)}
          {!saved && index === days.length - 1 && index > 0 && <button type="button" className="button secondary"
            onClick={() => setDays(current => current.slice(0, -1))}>Remove day</button>}
        </fieldset>;
      })}
      <div className="actions">
        <button type="button" className="button secondary" disabled={busy || days.length >= Math.min(setup.duration, 100)}
          onClick={() => setDays(current => [...current, blankDay()])}>Add day</button>
        <button className="button primary" disabled={busy}>Save materials and generate</button>
      </div>
    </form>
    <Status message={activeUpload || status} error={error} />
    {setup.days.length > 0 && <section className="stack">
      <h3>Lesson and assessment status</h3>
      {setup.days.map(day => {
        const job = day.processingJobs[0];
        return <article className="card stack" key={day.id}>
          <h4>Day {day.day} · {day.title}</h4>
          <p>{job ? statusLabels[job.status] ?? job.status : 'Waiting for materials'}{job && working.has(job.status) && ` · ${job.progress}%`}
            {day.visible && ' · Lesson published'}{job?.assessment?.isPublished && ' · Assessment published'}</p>
          {job?.errorMessage && <Status error={job.errorMessage} />}
          <div className="actions">
            {job?.assessmentId && <button className="button secondary" disabled={busy} onClick={() => void run(async () => {
              setEditing(false);
              setPreview(await send<AdminAssessmentItem>('/studio/assessments/' + job.assessmentId, 'GET'));
            })}>Preview lesson and assessment</button>}
            {job?.assessmentId && admin && <button className="button secondary" disabled={busy} onClick={() => void run(async () => {
              setEditing(true);
              setPreview(await send<AdminAssessmentItem>('/studio/assessments/' + job.assessmentId, 'GET'));
            })}>Edit generated content</button>}
            {job?.assessmentId && admin && day.visible && <button className="button secondary" disabled={busy || (!job.assessment?.isPublished && !day.canPublish)} onClick={() => void run(async () => {
              await send('/studio/assessments/' + job.assessmentId + (job.assessment?.isPublished ? '/unpublish' : '/publish'), 'POST');
            })}>{job.assessment?.isPublished ? 'Unpublish assessment' : 'Publish assessment'}</button>}
            {!working.has(job?.status ?? '') && <button className="button secondary" disabled={busy} onClick={() => void run(async () => {
              await send('/studio/lessons/' + day.id + '/day-learning/regenerate', 'POST');
            })}>{job?.status === 'READY' ? 'Regenerate' : 'Retry generation'}</button>}
          </div>
        </article>;
      })}
      {admin && <button className="button primary" disabled={busy || !setup.canPublish}
        onClick={() => void run(async () => { await send(path + '/publish', 'POST'); }, 'Course and all configured days published.')}>Publish day-wise course</button>}
      <DayLearningStudents path={path} days={setup.days} />
    </section>}
    {preview && (editing
      ? <EditGeneratedContent assessment={preview} onClose={() => setPreview(null)} />
      : <AssessmentPreviewModal assessment={preview} onClose={() => setPreview(null)} />)}
  </div>;
}

function EditGeneratedContent({ assessment, onClose }: { assessment: AdminAssessmentItem; onClose: () => void }) {
  const cache = useQueryClient();
  const [lesson, setLesson] = useState(assessment.preparedLesson);
  const [questions, setQuestions] = useState(() => assessment.questions.map(question => ({
    ...question, options: question.options.map(option => option.text), correct: question.options.findIndex(option => option.correct),
  })));
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  return <div className="modal-backdrop" role="dialog" aria-modal="true" aria-label="Edit generated content">
    <form className="modal-sheet card stack" onSubmit={async event => {
      event.preventDefault();
      setSaving(true);
      setError('');
      try {
        await send('/studio/assessments/' + assessment.id, 'PATCH', {
          preparedLesson: lesson, ...(!assessment.evidenceVerified && { questions }),
        });
        void cache.invalidateQueries();
        onClose();
      } catch (failure) { setError((failure as Error).message); }
      finally { setSaving(false); }
    }}>
      <h2>Edit {assessment.title}</h2>
      {lesson && <>
        <label>Lesson overview<textarea required value={lesson.overview} onChange={event => setLesson({ ...lesson, overview: event.target.value })} /></label>
        {lesson.sections.map((section, index) => <fieldset className="stack" key={index}>
          <legend>Lesson section {index + 1}</legend>
          <label>Title<input required value={section.title} onChange={event => setLesson({ ...lesson, sections: lesson.sections.map((item, i) =>
            i === index ? { ...item, title: event.target.value } : item) })} /></label>
          <label>Explanation<textarea required value={section.explanation} onChange={event => setLesson({ ...lesson, sections: lesson.sections.map((item, i) =>
            i === index ? { ...item, explanation: event.target.value } : item) })} /></label>
        </fieldset>)}
      </>}
      {assessment.evidenceVerified && <p>Regenerate the assessment to change evidence-validated questions.</p>}
      {!assessment.evidenceVerified && questions.map((question, index) => {
        const update = (change: Partial<typeof question>) => setQuestions(items => items.map((item, i) => i === index ? { ...item, ...change } : item));
        return <fieldset className="stack" key={question.id}>
          <legend>Question {index + 1}</legend>
          <label>Question<textarea required value={question.text} onChange={event => update({ text: event.target.value })} /></label>
          {question.options.map((option, i) => <label key={i}>Option {i + 1}<input required value={option} onChange={event =>
            update({ options: question.options.map((text, o) => o === i ? event.target.value : text) })} /></label>)}
          <label>Correct option<select value={question.correct} onChange={event => update({ correct: Number(event.target.value) })}>
            {question.options.map((_, i) => <option key={i} value={i}>Option {i + 1}</option>)}
          </select></label>
          <label>Answer explanation<textarea required value={question.explanation} onChange={event => update({ explanation: event.target.value })} /></label>
        </fieldset>;
      })}
      <Status error={error} />
      <div className="actions"><button className="button primary" disabled={saving}>Save edits</button>
        <button type="button" className="button secondary" onClick={onClose}>Close</button></div>
    </form>
  </div>;
}

type StudentDay = {
  id: string; studentName: string;
  overrides: { lessonId: string; reason: string }[];
  learning: { lessonId: string; finishedAt: string | null; attemptsResetAt: string | null }[];
  progress: { lessonId: string }[];
  attempts: { score: number | null; startedAt: string; submittedAt: string | null; quiz: { lessonId: string } }[];
};

function DayLearningStudents({ path, days }: { path: string; days: DayRow[] }) {
  const cache = useQueryClient();
  const [open, setOpen] = useState(false);
  const [error, setError] = useState('');
  const [selected, setSelected] = useState('');
  const [dayId, setDayId] = useState(days[0]?.id ?? '');
  const [reason, setReason] = useState('');
  const [busy, setBusy] = useState(false);
  const query = useData<StudentDay[]>(path + '/students', open);
  const student = query.data?.find(item => item.id === selected);
  const overridden = student?.overrides.some(item => item.lessonId === dayId);
  async function update(action: 'reset' | 'unlock') {
    setError('');
    setBusy(true);
    const endpoint = '/studio/enrollments/' + selected + '/lessons/' + dayId;
    try {
      if (action === 'reset') await send(endpoint + '/day-learning/reset', 'POST', { reason });
      else await send(endpoint + '/access', 'PUT', { unlocked: !overridden, reason });
      setReason('');
      void cache.invalidateQueries({ queryKey: [path + '/students'] });
    } catch (failure) { setError((failure as Error).message); }
    finally { setBusy(false); }
  }
  return <details className="card expandable" open={open} onToggle={event => setOpen(event.currentTarget.open)}>
    <summary>Student progress and overrides</summary>
    {open && <Data query={query}>{students => students.length ? <div className="stack">
      <label>Student<select value={selected} onChange={event => setSelected(event.target.value)}>
        <option value="">Choose student</option>{students.map(item => <option key={item.id} value={item.id}>{item.studentName}</option>)}
      </select></label>
      {student && <>
        <ul>{days.map((day, index) => {
          const complete = student.progress.some(item => item.lessonId === day.id);
          const record = student.learning.find(item => item.lessonId === day.id);
          const attempts = student.attempts.filter(item => item.quiz.lessonId === day.id);
          const scores = attempts.filter(item => item.submittedAt).map(item => item.score ?? 0);
          const used = attempts.filter(item => !record?.attemptsResetAt || item.startedAt >= record.attemptsResetAt).length;
          const unlocked = student.overrides.some(item => item.lessonId === day.id) ||
            days.slice(0, index).every(previous => student.progress.some(item => item.lessonId === previous.id));
          return <li key={day.id}>Day {day.day} · {complete ? 'Passed' : record?.finishedAt ? (scores.length ? 'Learning finished · Assessment not yet passed' : 'Learning finished · Awaiting assessment') :
            !day.visible ? 'Unpublished' : unlocked ? 'Unlocked' : 'Locked'}
            {scores.length > 0 && ` · Best score ${Math.max(...scores)}%`}{used > 0 && ` · ${used} attempts used`}</li>;
        })}</ul>
        <label>Day<select value={dayId} onChange={event => setDayId(event.target.value)}>
          {days.map(day => <option key={day.id} value={day.id}>Day {day.day} · {day.title}</option>)}
        </select></label>
        <label>Reason<input value={reason} onChange={event => setReason(event.target.value)} maxLength={400} /></label>
        <div className="actions">
          <button className="button secondary" disabled={busy || reason.trim().length < 5} onClick={() => void update('reset')}>Reset attempts</button>
          <button className="button secondary" disabled={busy || reason.trim().length < 5} onClick={() => void update('unlock')}>{overridden ? 'Remove override' : 'Unlock for student'}</button>
        </div>
        <Status error={error} />
      </>}
    </div> : <p>No active enrollments.</p>}</Data>}
  </details>;
}
