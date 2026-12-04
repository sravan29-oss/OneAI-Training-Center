import { useCallback, useEffect, useRef, useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { Link } from 'react-router-dom';
import type { DayMaterial, PreparedLesson } from '../shared/day-learning';
import { send, useData, type Course, type Lesson, type PathStepFile, type Quiz } from './api';
import { PdfViewer, ResourceFileList, VideoLecturePlayer } from './studio-media';
import { StudentAssessmentCard } from './student-assessment';
import { Data, Heading, Status } from './ui';

type DayLearning = {
  preparedLesson?: PreparedLesson & { material: Omit<DayMaterial, 'videos'> };
  learningObjectives?: string[];
  keyConcepts?: string[];
  materialsReady: boolean;
  videos: { id: string; title: string; url: string; fileId: string; watchedSeconds: number; percent: number; required: number }[];
  pdfs: { id: string; title: string; required: number; viewed: number }[];
  files: { id: string; kind?: 'RESOURCE' | 'FILE'; title: string; name: string; mime: string; description: string; downloadable: boolean; bytes: number }[];
  latestJob?: { status: string; progress: number };
  finishedAt: string | null;
  completedAt: string | null;
  quiz: Quiz | null;
};

const pending = new Set(['PENDING', 'PROCESSING', 'EXTRACTING', 'GENERATING', 'VALIDATING']);
const failed = new Set(['FAILED', 'AWAITING_TRANSCRIPT', 'CANCELLED']);

export function DayLearningPage({ lesson, courses }: { lesson: Lesson; courses: Course[] }) {
  const path = '/learning/lessons/' + encodeURIComponent(lesson.id) + '/day-learning';
  const query = useData<DayLearning>(path, true, current => {
    const data = current.state.data;
    const state = data?.latestJob?.status ?? '';
    if (pending.has(state)) return 3500;
    return data?.finishedAt && !data.quiz && !failed.has(state) ? 15000 : false;
  });
  const cache = useQueryClient();
  const assessment = useRef<HTMLDivElement>(null);
  const [openAssessment, setOpenAssessment] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const refresh = useCallback(() => { void cache.invalidateQueries({ queryKey: [path] }); }, [cache, path]);
  const quizId = query.data?.quiz?.id;
  useEffect(() => {
    if (!openAssessment || !quizId) return;
    assessment.current?.focus({ preventScroll: true });
    assessment.current?.scrollIntoView({ behavior: 'smooth', block: 'start' });
    setOpenAssessment(false);
  }, [openAssessment, quizId]);

  const course = courses.find(item => item.modules.some(module => module.lessons.some(day => day.id === lesson.id)));
  const days = course?.modules.flatMap(module => module.lessons).sort((a, b) => a.day - b.day) ?? [];
  const next = days[days.findIndex(day => day.id === lesson.id) + 1];

  async function finishLearning() {
    setBusy(true);
    setError('');
    try {
      await send(path + '/finish', 'POST');
      setOpenAssessment(true);
      refresh();
    } catch (failure) {
      setError((failure as Error).message);
    } finally {
      setBusy(false);
    }
  }

  return <Data query={query}>{data => {
    const prepared = data.preparedLesson;
    const objectives = [...new Set([...(prepared?.material.objectives.split('\n').map(value => value.trim()).filter(Boolean) ?? []),
      ...(data.learningObjectives ?? [])])];
    const concepts = [...new Set([...(prepared?.material.topics.split('\n').map(value => value.trim()).filter(Boolean) ?? []),
      ...(data.keyConcepts ?? [])])];
    const files: PathStepFile[] = data.files.map(file => ({
      ...file, fileId: file.id, title: file.title || file.name, visible: true, download: file.downloadable,
      language: 'Both',
      linkPath: file.kind === 'RESOURCE' ? '/studio/resources/' + encodeURIComponent(file.id) + '/link' : undefined,
    }));
    const state = data.latestJob?.status ?? '';
    return <div className="stack spaced">
      {course && <Link className="text-link" to={'/app/courses/' + course.id}>{course.title}</Link>}
      <Heading title={`Day ${lesson.day} · ${lesson.title}`} description={prepared?.material.description || prepared?.overview} />
      {prepared?.material.minutes && <div><span className="tag">About {prepared.material.minutes} minutes</span></div>}
      {objectives.length > 0 && <article className="card">
        <h2>Learning objectives</h2>
        <ul>{objectives.map(objective => <li key={objective}>{objective}</li>)}</ul>
      </article>}
      {prepared?.material.description && <article className="card"><h2>Lesson overview</h2><p>{prepared.overview}</p></article>}
      {prepared?.sections.map((section, index) => <article className="card" key={index}>
        <h2>{section.title}</h2>
        <p style={{ whiteSpace: 'pre-wrap' }}>{section.explanation}</p>
        <details><summary>Sources</summary><ul>{section.sourceReferences.map(ref => <li key={ref}>{ref.split(' · ').slice(1).join(' · ') || ref}</li>)}</ul></details>
      </article>)}
      {concepts.length > 0 && <article className="card"><h2>Key concepts</h2><ul>{concepts.map(concept => <li key={concept}>{concept}</li>)}</ul></article>}
      {data.pdfs.map(pdf => {
        const file = files.find(item => item.fileId === pdf.id);
        return file && <article className="card stack" key={pdf.id}>
          <h2>{pdf.title}</h2>
          {pdf.required > 0 && <p>{pdf.viewed} of {pdf.required} required pages viewed</p>}
          <PdfViewer file={file} linkPath={file.linkPath} lessonId={lesson.id} onReadingView={refresh} />
        </article>;
      })}
      {data.videos.map(video => <article className="card stack" key={video.id}>
        <VideoLecturePlayer lessonId={lesson.id} sectionId={video.id} title={video.title} url={video.url}
          files={files.filter(file => file.fileId === video.fileId)} durationHint={0}
          complete={video.percent >= video.required} student previousWatchedSeconds={video.watchedSeconds}
          onConfirmed={refresh} onPlaybackProgress={async (watchedSeconds, durationSeconds) => {
            await send(path + '/videos/' + encodeURIComponent(video.id), 'PUT', { watchedSeconds, durationSeconds });
            refresh();
          }} />
        {video.required > 0 && <p>{video.percent}% watched · {video.required}% required</p>}
      </article>)}
      <ResourceFileList files={files.filter(file => file.mime !== 'application/pdf' && !file.mime?.startsWith('video/'))} />
      <div className="card stack">
        <h2>{data.completedAt ? 'Day completed' : data.finishedAt ? 'Learning finished' : 'Finish this day’s learning'}</h2>
        {data.finishedAt ? <p>{data.completedAt ? 'You passed this day’s assessment.' : 'Pass the day assessment to unlock the next day.'}</p> : <>
          {!data.materialsReady && <p>Complete the required reading and playback progress first.</p>}
          <button type="button" className="button primary" disabled={busy || !data.materialsReady} onClick={() => void finishLearning()}>
            {busy ? 'Saving…' : 'Finish Learning'}
          </button>
        </>}
        <Status error={error} />
      </div>
      {data.finishedAt && <div ref={assessment} tabIndex={-1} className="stack">
        {data.quiz ? <StudentAssessmentCard quiz={data.quiz} ReleaseBadge={() => null} /> :
          <Status message={failed.has(state) ? 'This assessment needs staff attention. Your learning is saved. Return after staff have resolved the issue.' :
            pending.has(state) ? `Your learning is saved. The assessment is processing (${data.latestJob?.progress ?? 0}%).` :
              'Your learning is saved. This assessment is awaiting publication.'} />}
        {!data.quiz && !pending.has(state) && <button className="button secondary" onClick={refresh}>Check assessment status</button>}
      </div>}
      {data.completedAt && next && !next.access?.locked &&
        <Link className="button primary" to={'/app/lessons/' + next.id}>Continue to Day {next.day}</Link>}
    </div>;
  }}</Data>;
}
