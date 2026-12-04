import { useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { Sparkles } from 'lucide-react';
import type { DayGenerationPhases, MaterialGenerationInput, MaterialGenerationOptions, PreparedLesson } from '../shared/day-learning';
import { send, useData, type AdminAssessmentItem, type Course } from './api';
import { AssessmentPreviewModal } from './assessments-admin';
import { Data, Empty, Meter, Status } from './ui';

type Source = { id: string; name: string; mime: string; day: number | null; moduleId: string | null; published: boolean };
type Job = {
  id: string; day: number; title: string; lessonId: string; moduleId: string; visible: boolean; progress: number;
  status: string; stageMessage: string; errorMessage: string | null; output: MaterialGenerationOptions['output'];
  assessmentId: string | null; assessment: { title: string; isPublished: boolean; archivedAt: string | null } | null;
  phases?: DayGenerationPhases;
  sourceProgress: { id: string; name: string; status: string; error?: string }[];
  generationResult?: { lesson: PreparedLesson; learningObjectives: string[]; keyConcepts: string[] };
};
type Inventory = { course: { title: string; modules: { id: string; title: string }[] }; sources: Source[]; jobs: Job[]; canPublish: boolean };

const running = new Set(['PENDING', 'PROCESSING', 'EXTRACTING', 'GENERATING', 'VALIDATING']);
const stages: Record<string, string> = {
  PENDING: 'Queued', PROCESSING: 'Starting', EXTRACTING: 'Extracting', EXTRACTED: 'Extracted', GENERATING: 'Generating',
  VALIDATING: 'Validating', READY: 'Generated and validated', FAILED: 'Failed', AWAITING_TRANSCRIPT: 'Transcript required',
  CANCELLED: 'Superseded', UPLOADED: 'Uploaded',
};
const outputLabels = { LEARNING: 'Learning content', ASSESSMENT: 'Assessment', BOTH: 'Learning content and assessment' };
const phaseLabels = { PENDING: 'Waiting', RUNNING: 'Generating', READY: 'Ready for review', FAILED: 'Failed', SKIPPED: 'Not requested' };

export function CourseMaterialGenerator({ courses, admin }: { courses: Course[]; admin: boolean }) {
  const cache = useQueryClient();
  const [courseId, setCourseId] = useState('');
  const [scope, setScope] = useState<MaterialGenerationInput['scope']>('COURSE');
  const [target, setTarget] = useState('');
  const [sourceId, setSourceId] = useState('');
  const [language, setLanguage] = useState<MaterialGenerationOptions['language']>('auto');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [message, setMessage] = useState('');
  const [submittedJobIds, setSubmittedJobIds] = useState<string[]>([]);
  const [preview, setPreview] = useState<AdminAssessmentItem | null>(null);
  const activeCourse = courses.find(course => course.id === courseId && !course.archived) ?? courses.find(course => !course.archived);
  const prefix = '/studio/courses/' + encodeURIComponent(activeCourse?.id ?? '');
  const path = prefix + '/material-generation';
  const query = useData<Inventory>(path, Boolean(activeCourse), current =>
    current.state.data?.jobs.some(job => running.has(job.status)) ? 2200 : false);

  async function run(task: () => Promise<string | void>) {
    setBusy(true);
    setError('');
    setMessage('');
    try { setMessage(await task() || ''); }
    catch (failure) { setError((failure as Error).message); }
    finally {
      setBusy(false);
      void cache.invalidateQueries();
    }
  }

  function generate(output: MaterialGenerationOptions['output']) {
    const [targetType, value, assignedDay] = target.split('|');
    const criteria = scope === 'FILE' ? { sourceId } : scope === 'DAY'
      ? { ...(targetType === 'module' || value ? { moduleId: value } : {}), ...(assignedDay && { day: Number(assignedDay) }) } : {};
    void run(async () => {
      const result = await send<{ jobId: string | null }[]>(path, 'POST', { scope, output, language, ...criteria });
      const ids = result.flatMap(job => job.jobId ? [job.jobId] : []);
      setSubmittedJobIds(ids);
      if (!ids.length) return 'No generation job was scheduled for these materials.';
    });
  }

  return <section className="card stack">
    <div className="actions"><Sparkles size={18} /><h2>AI Automatic Assessment Generator</h2></div>
    {!activeCourse ? <Empty>Create a course and upload materials to start generation.</Empty> : <>
      <div className="editor-columns">
        <label>Generation Source Type<select value={scope} onChange={event => {
          setScope(event.target.value as MaterialGenerationInput['scope']); setTarget(''); setSourceId('');
        }}>
          <option value="COURSE">Entire Course</option>
          <option value="DAY">Course Day / Module</option>
          <option value="FILE">Individual Uploaded File</option>
        </select></label>
        <label>Course<select aria-label="Course" value={activeCourse.id} onChange={event => {
          setCourseId(event.target.value); setTarget(''); setSourceId(''); setMessage(''); setError(''); setSubmittedJobIds([]);
        }}>{courses.filter(course => !course.archived).map(course => <option key={course.id} value={course.id}>{course.title}</option>)}</select></label>
        <label>Target language<select value={language} onChange={event => setLanguage(event.target.value as MaterialGenerationOptions['language'])}>
          <option value="auto">Auto (match source)</option><option>English</option><option>Telugu</option><option>Tenglish</option>
        </select></label>
      </div>
      <Data query={query}>{inventory => {
        const moduleNames = new Map(inventory.course.modules.map(module => [module.id, module.title]));
        const placement = (source: Source) =>
          [source.moduleId && moduleNames.get(source.moduleId), source.day && 'Day ' + source.day].filter(Boolean).join(' · ') || 'Course-wide';
        const placements = new Map(inventory.sources.filter(source => source.day).map(source =>
          [`day|${source.moduleId ?? ''}|${source.day}`, `Day ${source.day}${source.moduleId ? ' · ' + moduleNames.get(source.moduleId) : ''}`]));
        for (const job of inventory.jobs) {
          placements.set(`day|${job.moduleId}|${job.day}`, `Day ${job.day} · ${job.title}`);
        }
        const statuses = new Map<string, string>();
        for (const job of inventory.jobs) {
          for (const source of job.sourceProgress) if (!statuses.has(source.id)) statuses.set(source.id, stages[source.status] ?? source.status);
        }
        const blocked = busy || !inventory.sources.length || (scope === 'DAY' && !target) || (scope === 'FILE' && !sourceId);
        const latest = new Map<string, Job>();
        for (const job of inventory.jobs) {
          const key = job.lessonId + '/' + job.output;
          if (!latest.has(key)) latest.set(key, job);
        }
        const jobs = [...latest.values()];
        const submitted = inventory.jobs.filter(job => submittedJobIds.includes(job.id));
        const awaitingStatus = submitted.length < submittedJobIds.length;
        const activeCount = submitted.filter(job => running.has(job.status)).length;
        const failedCount = submitted.filter(job => ['FAILED', 'AWAITING_TRANSCRIPT'].includes(job.status)).length;
        const readyCount = submitted.filter(job => job.status === 'READY').length;
        return <>
          {scope === 'DAY' && <label>Day or module<select value={target} onChange={event => setTarget(event.target.value)}>
            <option value="">Select a day or module</option>
            {[...placements].map(([id, title]) => <option value={id} key={id}>{title}</option>)}
            {inventory.course.modules.filter(module => inventory.sources.some(source => source.moduleId === module.id) || inventory.jobs.some(job => job.moduleId === module.id))
              .map(module => <option value={'module|' + module.id} key={module.id}>Module · {module.title}</option>)}
          </select></label>}
          {scope === 'FILE' && <label>Uploaded file<select value={sourceId} onChange={event => setSourceId(event.target.value)}>
            <option value="">Select an uploaded file</option>
            {inventory.sources.map(source => <option value={source.id} key={source.id}>
              {source.name} · {source.mime} · {inventory.course.title} · {placement(source)} · {source.published ? 'Uploaded' : 'Uploaded, hidden'} · {statuses.get(source.id) || 'Awaiting processing'}
            </option>)}
          </select></label>}
          <div className="actions">
            <button type="button" className="button secondary" disabled={blocked} onClick={() => generate('LEARNING')}>Generate Learning Content</button>
            <button type="button" className="button secondary" disabled={blocked} onClick={() => generate('ASSESSMENT')}>Generate Assessment</button>
            <button type="button" className="button primary" disabled={blocked} onClick={() => generate('BOTH')}>Generate Both</button>
          </div>
          {activeCount > 0 && <p role="status">Generation in progress for {activeCount} {activeCount === 1 ? 'day' : 'days'}.</p>}
          {failedCount > 0 && <Status error={`Generation failed for ${failedCount} ${failedCount === 1 ? 'day' : 'days'}. Review the job below and retry.`} />}
          {readyCount > 0 && <p role="status">Generated and validated {readyCount} {readyCount === 1 ? 'day' : 'days'}.</p>}
          <details>
            <summary>Discovered materials ({inventory.sources.length})</summary>
            <ul>{inventory.sources.map(source => <li key={source.id}>
              {source.name} · {source.mime} · {placement(source)} · {statuses.get(source.id) || 'Uploaded'}
            </li>)}</ul>
          </details>
          {jobs.length > 0 && <section className="stack">
            <h3>{inventory.course.title} generation activity</h3>
            {jobs.map(job => <article className="card stack" key={job.id}>
              <h4>Day {job.day} · {job.title}</h4>
              <p>{outputLabels[job.output]} · {job.visible && job.assessment?.isPublished ? 'Published' : stages[job.status] || job.status}</p>
              <Meter value={job.progress} />
              {job.stageMessage && <p>{job.stageMessage}</p>}
              {job.phases && <ul>
                {([['Learning content', job.phases.learning], ['Assessment', job.phases.assessment]] as const)
                  .filter(([, phase]) => phase.status !== 'SKIPPED').map(([label, phase]) => <li key={label}>
                    {label} · {phaseLabels[phase.status]}{phase.error && ` · ${phase.error}`}
                  </li>)}
              </ul>}
              {job.errorMessage && <Status error={job.errorMessage} />}
              {job.sourceProgress.length > 0 && <ul>{job.sourceProgress.map(source => <li key={source.id}>
                {source.name} · {stages[source.status] || source.status}{source.error && ` · ${source.error}`}
              </li>)}</ul>}
              {job.generationResult && <details>
                <summary>Preview generated learning content</summary>
                <p>{job.generationResult.lesson.overview}</p>
                <ul>{job.generationResult.learningObjectives.map(objective => <li key={objective}>{objective}</li>)}</ul>
                {job.generationResult.lesson.sections.map((section, index) => <article key={index} className="stack">
                  <h5>{section.title}</h5><p>{section.explanation}</p><small>{section.sourceReferences.join(' · ')}</small>
                </article>)}
              </details>}
              <div className="actions">
                {job.assessmentId && <button type="button" className="button secondary" disabled={busy} onClick={() => void run(async () => {
                  setPreview(await send<AdminAssessmentItem>('/studio/assessments/' + job.assessmentId, 'GET'));
                })}>Preview assessment</button>}
                {!running.has(job.status) && <button type="button" className="button secondary" disabled={busy} onClick={() => void run(async () => {
                  const result = await send<{ id: string }>('/studio/material-generation/jobs/' + job.id + '/retry', 'POST');
                  setSubmittedJobIds([result.id]);
                })}>{job.status === 'READY' ? 'Regenerate' : 'Retry processing'}</button>}
              </div>
            </article>)}
            {admin && <button type="button" className="button primary" disabled={busy || awaitingStatus || !inventory.canPublish}
              onClick={() => void run(async () => {
                await send(prefix + '/day-learning/publish', 'POST');
                return 'Generated days and assessments published.';
              })}>Publish generated course plan</button>}
          </section>}
        </>;
      }}</Data>
    </>}
    <Status message={message} error={error} />
    {preview && <AssessmentPreviewModal assessment={preview} onClose={() => setPreview(null)} />}
  </section>;
}
