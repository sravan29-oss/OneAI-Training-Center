import { useEffect, useRef, useState } from 'react';
import { Link, useNavigate, useSearchParams } from 'react-router-dom';
import {
  Archive,
  ArrowDown,
  ArrowUp,
  BookOpen,
  CheckCircle2,
  ClipboardCheck,
  Eye,
  FileText,
  Film,
  History,
  Layers,
  Lock,
  Plus,
  Rocket,
  Save,
  Send,
  Sparkles,
  Trash2,
  Upload,
  Users,
  X,
  XCircle,
} from 'lucide-react';
import { useQueryClient } from '@tanstack/react-query';
import {
  assessSectionReadiness,
  canonicalSectionKinds,
  sectionCategory,
  type Section,
  type SectionKind,
} from '../shared/studio';
import {
  formatDate,
  invalidateCourseQueries,
  send,
  uploadWithProgress,
  useAction,
  useData,
  type Assignment,
  type Course,
  type CourseResourceItem,
  type Lesson,
  type Module,
  type StudioEditorData,
  type StudioSummary,
  type TeachingFileMeta,
  type User,
} from './api';
import { RichEditor } from './rich-editor';
import { RichRenderer } from './rich-renderer';
import { AuthorizedFilePreview, downloadFromSignedLink, PdfResourceDeck, PersonalContentManager, VideoLecturePlayer } from './studio-media';
import { blankQuestion, CurriculumQualityReport, LessonFields, QuizFields, readLessonFields, type QuestionForm } from './staff-content';
import { Data, Empty, Feedback, PageNotFound, Status, formValues } from './ui';
import { videoSource } from '../shared/studio';
import { CourseThumbnail, cropThumbnailImage } from './course-thumbnail';
import { LessonAutoAssessmentPanel } from './assessments-admin';
import { DayLearningSetupPanel } from './day-learning-admin';

type StaffQuiz = {
  id: string;
  title: string;
  durationSeconds: number;
  passPercent: number;
  maxAttempts: number;
  required: boolean;
  questions: { text: string; explanation: string; difficulty: string; options: { text: string; correct: boolean }[] }[];
};

const makeUuid = () => {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') return crypto.randomUUID();
  return 'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g, ch => {
    const r = (Math.random() * 16) | 0;
    return (ch === 'x' ? r : (r & 0x3) | 0x8).toString(16);
  });
};

export function AdminContentAnalytics({ admin, onOpenStudio }: { admin: boolean; onOpenStudio: (lessonId: string) => void }) {
  const cache = useQueryClient();
  const summaryQuery = useData<StudioSummary>('/studio/summary');
  const [selected, setSelected] = useState<string[]>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [message, setMessage] = useState('');

  const runBulk = async (action: 'REVIEW' | 'APPROVED' | 'PUBLISHED' | 'UNPUBLISHED') => {
    if (!selected.length) return;
    setBusy(true);
    setError('');
    setMessage('');
    try {
      await send('/studio/publication', 'POST', { lessonIds: selected, action });
      setMessage(`Applied ${action.toLowerCase()} to ${selected.length} lesson(s).`);
      setSelected([]);
      void cache.invalidateQueries();
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  };

  return (
    <details className="card expandable" open>
      <summary>Content Management Analytics & Bulk Publishing</summary>
      <Data query={summaryQuery}>
        {s => (
          <div className="stack spaced">
            <div className="metrics analytics-grid">
              {[
                ['Courses', s.courses, BookOpen],
                ['Modules', s.modules, Layers],
                ['Total lessons', s.lessons, FileText],
                ['Draft lessons', s.draftLessons, Save],
                ['Published lessons', s.publishedLessons, Rocket],
                ['Incomplete lessons', s.incompleteLessons, XCircle],
                ['Total resources', s.totalResources ?? s.totalFiles, FileText],
                ['PDF resources', s.pdfResources ?? s.uploadedPdfs, FileText],
                ['Video resources', s.videoResources ?? s.videoLectures, Film],
                ['Enrolled students', s.students, Users],
              ].map(([label, val, Icon]) => {
                const I = Icon as typeof BookOpen;
                return (
                  <article className="card metric" key={String(label)}>
                    <I size={18} />
                    <strong>{String(val)}</strong>
                    <span>{String(label)}</span>
                  </article>
                );
              })}
            </div>

            {admin && (
              <div className="actions">
                <button
                  type="button"
                  className="button secondary"
                  onClick={() => setSelected(s.rows.filter(r => r.ready).map(r => r.id))}
                >
                  Select all ready ({s.rows.filter(r => r.ready).length})
                </button>
                <button type="button" className="button secondary" disabled={!selected.length || busy} onClick={() => void runBulk('REVIEW')}>
                  Bulk submit review
                </button>
                <button type="button" className="button secondary" disabled={!selected.length || busy} onClick={() => void runBulk('APPROVED')}>
                  Bulk approve
                </button>
                <button type="button" className="button primary" disabled={!selected.length || busy} onClick={() => void runBulk('PUBLISHED')}>
                  Bulk publish validated ({selected.length})
                </button>
                <button type="button" className="button secondary" disabled={!selected.length || busy} onClick={() => void runBulk('UNPUBLISHED')}>
                  Bulk unpublish
                </button>
              </div>
            )}
            <Status error={error} message={message} />

            <details className="expandable">
              <summary>Content Readiness by Day ({s.rows.filter(r => r.ready).length} / {s.rows.length} ready)</summary>
              <div className="table-wrap spaced">
                <table>
                  <thead>
                    <tr>
                      {admin && <th>Pick</th>}
                      <th>Day</th>
                      <th>Lesson</th>
                      <th>Workflow</th>
                      <th>PDFs / Files</th>
                      <th>Videos</th>
                      <th>Readiness</th>
                      <th>Action</th>
                    </tr>
                  </thead>
                  <tbody>
                    {s.rows.map(row => (
                      <tr key={row.id}>
                        {admin && (
                          <td>
                            <input
                              type="checkbox"
                              aria-label={'Select Day ' + row.day}
                              checked={selected.includes(row.id)}
                              onChange={e => setSelected(cur => e.target.checked ? [...cur, row.id] : cur.filter(id => id !== row.id))}
                            />
                          </td>
                        )}
                        <td>W{row.week} · D{row.day}</td>
                        <td><strong>{row.title}</strong></td>
                        <td><span className="tag">{row.visible ? 'PUBLISHED' : row.state}</span>{row.aiGenerated && <small>AI draft</small>}</td>
                        <td>{row.pdfs} PDF · {row.files} total</td>
                        <td>{row.videos}</td>
                        <td>
                          {row.ready ? <span className="status-inline-ok">Ready</span> : <span className="status-inline-err">{row.issues[0] || 'Needs work'}</span>}
                        </td>
                        <td>
                          <button type="button" className="button secondary" onClick={() => onOpenStudio(row.id)}>Open studio</button>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </details>
          </div>
        )}
      </Data>
    </details>
  );
}

export function VisualCourseBuilder({
  courses,
  admin,
  routeCourseId,
  routeStudioId,
}: {
  courses: Course[];
  admin: boolean;
  routeCourseId?: string;
  routeStudioId?: string;
}) {
  const [searchParams, setSearchParams] = useSearchParams();
  const navigate = useNavigate();
  const studioLessonId = routeStudioId ?? searchParams.get('studio') ?? '';
  const previewLessonId = searchParams.get('preview') ?? '';

  const setStudioLessonId = (lessonId: string) => {
    if (routeStudioId && !lessonId) {
      navigate(routeCourseId ? '/app/courses/' + encodeURIComponent(routeCourseId) : '/app/courses');
      return;
    }
    setSearchParams(prev => {
      const next = new URLSearchParams(prev);
      if (lessonId) {
        for (const key of Array.from(next.keys())) {
          if (key.startsWith('edit_')) next.delete(key);
        }
        next.set('studio', lessonId);
      } else {
        next.delete('studio');
      }
      return next;
    });
  };

  const setPreviewLessonId = (lessonId: string) => {
    setSearchParams(prev => {
      const next = new URLSearchParams(prev);
      if (lessonId) next.set('preview', lessonId);
      else next.delete('preview');
      return next;
    }, { replace: true });
  };

  if (studioLessonId) {
    return (
      <div className="stack">
        <div className="actions">
          <button type="button" className="button secondary" onClick={() => setStudioLessonId('')}>
            ← Back to Course Builder
          </button>
        </div>
        <LessonStudioWorkspace
          lessonId={studioLessonId}
          admin={admin}
          onPreview={() => setPreviewLessonId(studioLessonId)}
        />
        {previewLessonId && <StudentPreviewModal lessonId={previewLessonId} onClose={() => setPreviewLessonId('')} />}
      </div>
    );
  }

  const visibleCourses = routeCourseId ? courses.filter(c => c.id === routeCourseId) : courses;
  if (routeCourseId && !visibleCourses.length) {
    return <PageNotFound title="Course not found" message="The requested course is unavailable or outside your scope." homeTo="/app/courses" homeLabel="Back to all courses" />;
  }

  const filter = searchParams.get('filter') ?? 'all';
  const setFilter = (value: string) => {
    setSearchParams(prev => {
      const next = new URLSearchParams(prev);
      if (value === 'all') next.delete('filter');
      else next.set('filter', value);
      return next;
    }, { replace: true });
  };

  const courseWorkflowStatus = (c: Course) => c.status ?? (c.archived ? 'ARCHIVED' : c.published ? 'PUBLISHED' : 'DRAFT');
  const nonArchived = visibleCourses.filter(c => courseWorkflowStatus(c) !== 'ARCHIVED');
  const draftList = nonArchived.filter(c => courseWorkflowStatus(c) === 'DRAFT');
  const reviewList = nonArchived.filter(c => courseWorkflowStatus(c) === 'REVIEW');
  const publishedList = nonArchived.filter(c => courseWorkflowStatus(c) === 'PUBLISHED');
  const archivedList = visibleCourses.filter(c => courseWorkflowStatus(c) === 'ARCHIVED');

  const filteredCourses = routeCourseId
    ? visibleCourses
    : filter === 'draft'
      ? draftList
      : filter === 'review'
        ? reviewList
        : filter === 'published'
          ? publishedList
          : filter === 'archived'
            ? archivedList
            : nonArchived;

  return (
    <div className="stack">
      {routeCourseId && (
        <div className="actions">
          <Link to="/app/courses" className="button secondary">← All courses</Link>
        </div>
      )}
      {!routeCourseId && <AdminContentAnalytics admin={admin} onOpenStudio={setStudioLessonId} />}
      {!routeCourseId && <CurriculumQualityReport />}
      {!routeCourseId && admin && filter !== 'archived' && <CourseBuilderForm courses={courses} />}
      {!routeCourseId && (
        <div className="card list-row">
          <div className="segmented" role="tablist" aria-label="Course status filter">
            <button type="button" role="tab" aria-selected={filter === 'all'} aria-pressed={filter === 'all'} onClick={() => setFilter('all')}>
              All ({nonArchived.length})
            </button>
            <button type="button" role="tab" aria-selected={filter === 'draft'} aria-pressed={filter === 'draft'} onClick={() => setFilter('draft')}>
              Draft ({draftList.length})
            </button>
            <button type="button" role="tab" aria-selected={filter === 'review'} aria-pressed={filter === 'review'} onClick={() => setFilter('review')}>
              In review ({reviewList.length})
            </button>
            <button type="button" role="tab" aria-selected={filter === 'published'} aria-pressed={filter === 'published'} onClick={() => setFilter('published')}>
              Published ({publishedList.length})
            </button>
            <button type="button" role="tab" aria-selected={filter === 'archived'} aria-pressed={filter === 'archived'} onClick={() => setFilter('archived')}>
              Archived ({archivedList.length})
            </button>
          </div>
          {filter === 'archived' && <small>Archived courses are hidden from public and student portals. Restore a course to move it back to Drafts.</small>}
        </div>
      )}
      <div className="stack">
        {filteredCourses.map(course => (
          <CourseBuilderCard
            key={course.id}
            course={course}
            courses={courses}
            admin={admin}
            defaultEditOpen={Boolean(routeCourseId)}
            onOpenStudio={setStudioLessonId}
            onPreview={setPreviewLessonId}
          />
        ))}
      </div>
      {!filteredCourses.length && (
        <Empty>
          {filter === 'archived'
            ? 'No archived courses.'
            : filter === 'draft'
              ? 'No draft courses.'
              : filter === 'review'
                ? 'No courses waiting for review.'
                : filter === 'published'
                  ? 'No published courses yet. Publish a validated course to make it live.'
                  : 'No administrator courses created yet. Use "Create new course" above to add one.'}
        </Empty>
      )}
      {previewLessonId && <StudentPreviewModal lessonId={previewLessonId} onClose={() => setPreviewLessonId('')} />}
    </div>
  );
}

function toSlug(value: string) {
  return value.toLowerCase().trim().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 100);
}

function CourseBuilderForm({ course, courses, expanded, onExpandedChange }: { course?: Course; courses: Course[]; expanded?: boolean; onExpandedChange?: (value: boolean) => void }) {
  const cache = useQueryClient();
  const formRef = useRef<HTMLFormElement>(null);
  const thumbFileRef = useRef<HTMLInputElement>(null);
  const resourceFileRef = useRef<HTMLInputElement>(null);
  const [saving, setSaving] = useState(false);
  const [slugValue, setSlugValue] = useState(course?.slug ?? '');
  const [slugEdited, setSlugEdited] = useState(Boolean(course));
  const [thumbnailUrl, setThumbnailUrl] = useState(course?.thumbnail ?? '');
  const [pendingThumb, setPendingThumb] = useState<File | null>(null);
  const [cropZoom, setCropZoom] = useState(1);
  const [cropX, setCropX] = useState(0);
  const [cropY, setCropY] = useState(0);
  const [pendingPdf, setPendingPdf] = useState<File | null>(null);
  const [pendingPdfTitle, setPendingPdfTitle] = useState('');
  const [pendingYoutube, setPendingYoutube] = useState('');
  const [thumbProgress, setThumbProgress] = useState<number | null>(null);
  const [thumbError, setThumbError] = useState('');
  const [extraStatus, setExtraStatus] = useState('');
  const [selectedPreview, setSelectedPreview] = useState('');

  const courseStatus = course ? (course.status ?? (course.archived ? 'ARCHIVED' : course.published ? 'PUBLISHED' : 'DRAFT')) : 'DRAFT';
  const [statusField, setStatusField] = useState<'DRAFT' | 'REVIEW' | 'PUBLISHED' | 'ARCHIVED'>(courseStatus);

  useEffect(() => {
    if (!course) return;
    setSlugValue(course.slug ?? '');
    setThumbnailUrl(course.thumbnail ?? '');
    setStatusField(courseStatus);
  }, [course?.id, course?.slug, course?.thumbnail, courseStatus]);

  useEffect(() => {
    if (!pendingThumb) { setSelectedPreview(''); return; }
    const url = URL.createObjectURL(pendingThumb);
    setSelectedPreview(url);
    return () => URL.revokeObjectURL(url);
  }, [pendingThumb]);

  const uploadThumb = async (courseId: string, file: File) => {
    setThumbError('');
    setThumbProgress(0);
    try {
      const processed = await cropThumbnailImage(file, { zoom: cropZoom, offsetX: cropX, offsetY: cropY });
      const fd = new FormData();
      fd.append('file', processed);
      const uploaded = await uploadWithProgress<{ thumbnail: string }>('/studio/courses/' + courseId + '/thumbnail', fd, setThumbProgress);
      if (uploaded?.thumbnail) setThumbnailUrl(uploaded.thumbnail);
    } finally {
      window.setTimeout(() => setThumbProgress(null), 800);
    }
  };

  return (
    <details className="card expandable editor" open={course ? expanded : undefined}>
      <summary onClick={course ? event => { event.preventDefault(); onExpandedChange?.(!expanded); } : undefined}>{course ? 'Course builder settings & completion rules' : 'Create new course'}</summary>
      <form
        ref={formRef}
        className="form"
        onSubmit={async event => {
          const data = formValues(event);
          setExtraStatus('');
          setThumbError('');
          setSaving(true);
          let savedSettings = false;
          try {
            const cleanThumbInput = thumbnailUrl.trim();
            const sendExternalThumb = !pendingThumb && (!course || cleanThumbInput !== (course.thumbnail ?? '')) && !cleanThumbInput.startsWith('/api/studio/courses/');
            const statusValue = course ? (String(data.get('status') ?? courseStatus) as 'DRAFT' | 'REVIEW' | 'PUBLISHED' | 'ARCHIVED') : undefined;
            const payload = {
              title: String(data.get('title') ?? ''),
              slug: String(data.get('slug') ?? ''),
              description: String(data.get('description') ?? ''),
              category: String(data.get('category') ?? ''),
              level: String(data.get('level') ?? 'Beginner'),
              languages: String(data.get('languages') ?? 'English, Telugu'),
              objectives: String(data.get('objectives') ?? ''),
              ...(sendExternalThumb ? { thumbnail: cleanThumbInput } : {}),
              duration: Number(data.get('duration') || 30),
              releaseMode: String(data.get('releaseMode') ?? 'OPEN'),
              prerequisiteCourseId: String(data.get('prerequisiteCourseId') ?? '') || null,
              strictDays: data.get('strictDays') === 'on',
              enrollmentOpen: data.get('enrollmentOpen') === 'on',
              publicVisible: data.get('publicVisible') === 'on',
              ...(course && statusValue ? {
                status: statusValue,
                published: statusValue === 'PUBLISHED',
                archived: statusValue === 'ARCHIVED',
              } : {}),
              requireAllLessons: data.get('requireAllLessons') === 'on',
              requireRequiredQuizzes: data.get('requireRequiredQuizzes') === 'on',
              requireAllAssignments: data.get('requireAllAssignments') === 'on',
              minAttendancePercent: data.get('minAttendancePercent') ? Number(data.get('minAttendancePercent')) : null,
              completionNotes: String(data.get('completionNotes') ?? ''),
            };
            const savedCourse = await send<Course>('/staff/courses' + (course ? '/' + course.id : ''), course ? 'PATCH' : 'POST', payload);
            savedSettings = true;

            if (savedCourse?.id) {
              if (pendingThumb) {
                await uploadThumb(savedCourse.id, pendingThumb);
                setPendingThumb(null);
                setCropZoom(1); setCropX(0); setCropY(0);
                if (thumbFileRef.current) thumbFileRef.current.value = '';
              }
              if (!course && pendingPdf) {
                const fd = new FormData();
                fd.append('file', pendingPdf);
                fd.append('title', pendingPdfTitle.trim() || pendingPdf.name.replace(/\.[^.]+$/, ''));
                fd.append('language', 'Both');
                fd.append('published', 'true');
                fd.append('downloadable', 'true');
                await uploadWithProgress('/studio/courses/' + savedCourse.id + '/resources/upload', fd);
                setPendingPdf(null);
                setPendingPdfTitle('');
                if (resourceFileRef.current) resourceFileRef.current.value = '';
              }
              if (!course && pendingYoutube.trim()) {
                await send('/studio/courses/' + savedCourse.id + '/resources', 'POST', {
                  title: 'Course Video Lecture',
                  kind: 'VIDEO',
                  url: pendingYoutube.trim(),
                  language: 'Both',
                  published: true,
                });
                setPendingYoutube('');
              }
              if (!course) {
                formRef.current?.reset();
                setSlugValue('');
                setSlugEdited(false);
                setThumbnailUrl('');
              }
              await invalidateCourseQueries(cache, savedCourse.id);
              setExtraStatus('Saved.');
            }
          } catch (err) {
            setThumbError(savedSettings ? 'Course settings were saved, but a media upload failed: ' + (err as Error).message : (err as Error).message);
          } finally {
            setSaving(false);
          }
        }}
      >
        <div className="editor-columns">
          <label>
            Course title
            <input
              name="title"
              defaultValue={course?.title}
              required
              onChange={e => {
                if (!course && !slugEdited) setSlugValue(toSlug(e.target.value));
              }}
            />
          </label>
          <label>
            URL slug
            <input
              name="slug"
              value={slugValue}
              onChange={e => {
                setSlugEdited(true);
                setSlugValue(e.target.value);
              }}
              pattern="[a-z0-9]+(-[a-z0-9]+)*"
              required
            />
          </label>
          <label>Category<input name="category" defaultValue={course?.category ?? ''} placeholder="e.g. Artificial Intelligence" /></label>
          <label>
            Course level
            <select name="level" defaultValue={course?.level ?? 'Beginner'}>
              <option value="Beginner">Beginner</option>
              <option value="Intermediate">Intermediate</option>
              <option value="Advanced">Advanced</option>
            </select>
          </label>
          <label>Duration (days)<input name="duration" type="number" min={1} max={730} defaultValue={course?.duration ?? 30} required /></label>
          <label>Available languages<input name="languages" defaultValue={course?.languages ?? 'English, Telugu'} /></label>
        </div>

        <label>Description<textarea name="description" defaultValue={course?.description} required rows={3} /></label>
        <label>Learning objectives<textarea name="objectives" defaultValue={course?.objectives ?? ''} rows={3} placeholder="Key outcomes students achieve after completing this course." /></label>

        <section className="course-thumbnail-editor" aria-label="Course thumbnail">
          <h3>Course thumbnail</h3>
          {selectedPreview ? (
            <div className="course-thumbnail">
              <img
                src={selectedPreview}
                alt="Selected course cover preview"
                style={{
                  transform: `scale(${cropZoom})`,
                  objectPosition: `${cropX + 50}% ${cropY + 50}%`,
                }}
              />
            </div>
          ) : course ? (
            <CourseThumbnail course={{ ...course, thumbnail: thumbnailUrl }} adminPreview />
          ) : (
            <div className="course-thumbnail"><span className="course-thumbnail-fallback">Add a course cover</span></div>
          )}
          <small>JPG, JPEG, PNG or WEBP, up to 5 MB. Stored securely and displayed in Admin, Public Catalog, and Student Portal.</small>
          {pendingThumb && (
            <div className="course-crop-controls">
              <label>Zoom ({cropZoom.toFixed(1)}x)<input type="range" min={1} max={1.8} step={0.1} value={cropZoom} onChange={e => setCropZoom(Number(e.target.value))} /></label>
              <label>Horizontal crop<input type="range" min={-50} max={50} step={5} value={cropX} onChange={e => setCropX(Number(e.target.value))} /></label>
              <label>Vertical crop<input type="range" min={-50} max={50} step={5} value={cropY} onChange={e => setCropY(Number(e.target.value))} /></label>
              <button type="button" className="button secondary" onClick={() => { setCropZoom(1); setCropX(0); setCropY(0); }}>Reset framing</button>
            </div>
          )}
        </section>
        <div className="editor-columns">
          <label>
            Thumbnail URL (HTTPS or uploaded)
            <input name="thumbnail" value={thumbnailUrl} onChange={e => setThumbnailUrl(e.target.value)} placeholder="https://..." />
          </label>
          <label>
            Upload thumbnail image (PNG/JPG/WEBP)
            <input
              ref={thumbFileRef}
              type="file"
              accept=".png,.jpg,.jpeg,.webp"
              onChange={e => {
                const f = e.target.files?.[0] ?? null;
                if (f && (!['image/png', 'image/jpeg', 'image/webp'].includes(f.type) || f.size > 5 * 1024 * 1024)) {
                  setThumbError('Choose a JPG, JPEG, PNG or WEBP image up to 5 MB.');
                  e.target.value = '';
                  return;
                }
                setThumbError('');
                setCropZoom(1); setCropX(0); setCropY(0);
                setPendingThumb(f);
              }}
            />
            {thumbProgress !== null && <small>Uploading thumbnail {thumbProgress}%…</small>}
            {pendingThumb && <small>Ready to upload: {pendingThumb.name}</small>}
          </label>
          {course && pendingThumb && (
            <button
              type="button"
              className="button secondary"
              disabled={saving || thumbProgress !== null}
              onClick={async () => {
                setThumbError(''); setExtraStatus('');
                try {
                  await uploadThumb(course.id, pendingThumb);
                  setPendingThumb(null);
                  setCropZoom(1); setCropX(0); setCropY(0);
                  if (thumbFileRef.current) thumbFileRef.current.value = '';
                  await invalidateCourseQueries(cache, course.id);
                  setExtraStatus('Course thumbnail uploaded.');
                } catch (err) { setThumbError((err as Error).message); }
              }}
            >
              Upload / replace thumbnail
            </button>
          )}
          {(course?.thumbnail || pendingThumb) && (
            <button type="button" className="button secondary" onClick={async () => {
              setThumbError(''); setExtraStatus('');
              if (pendingThumb) {
                setPendingThumb(null);
                setCropZoom(1); setCropX(0); setCropY(0);
                if (thumbFileRef.current) thumbFileRef.current.value = '';
                if (!course) return;
              }
              if (!course) return;
              try {
                await send('/studio/courses/' + course.id + '/thumbnail', 'DELETE');
                setThumbnailUrl('');
                await invalidateCourseQueries(cache, course.id);
                setExtraStatus('Course thumbnail removed.');
              } catch (err) { setThumbError((err as Error).message); }
            }}>Remove thumbnail</button>
          )}
        </div>

        {!course && (
          <fieldset className="editor-group">
            <legend>Upload PDF / Teaching Materials & YouTube Video (optional)</legend>
            <div className="editor-columns">
              <label>
                Upload PDF, Slides, Image, or Document
                <input
                  ref={resourceFileRef}
                  type="file"
                  accept=".pdf,.doc,.docx,.ppt,.pptx,.jpg,.jpeg,.png,.webp,.mp4,.webm,.txt,.md,.csv"
                  onChange={e => {
                    const f = e.target.files?.[0] ?? null;
                    setPendingPdf(f);
                    if (f && !pendingPdfTitle) setPendingPdfTitle(f.name.replace(/\.[^.]+$/, ''));
                  }}
                />
                {pendingPdf && <small>Selected: {pendingPdf.name}</small>}
              </label>
              <label>
                PDF / Resource title
                <input value={pendingPdfTitle} onChange={e => setPendingPdfTitle(e.target.value)} placeholder="e.g. Day 1 Notes PDF" />
              </label>
              <label>
                YouTube video or playlist URL
                <input type="url" value={pendingYoutube} onChange={e => setPendingYoutube(e.target.value)} placeholder="https://www.youtube.com/watch?v=..." />
              </label>
            </div>
            <small>You can also upload PDFs, images, and YouTube links inside any Course card or inside each Lesson Studio after saving.</small>
          </fieldset>
        )}

        <Status error={thumbError} message={extraStatus} />

        <fieldset className="editor-group">
          <legend>Release rules & enrollment</legend>
          <div className="editor-columns">
            <label>
              Weekly release method
              <select name="releaseMode" defaultValue={course?.releaseMode ?? 'OPEN'}>
                <option value="OPEN">All weeks available</option>
                <option value="SEQUENTIAL">Sequential week completion</option>
                <option value="DATE_BASED">Weekly from course start date</option>
              </select>
            </label>
            <label>
              Minimum attendance % (optional override)
              <input name="minAttendancePercent" type="number" min={0} max={100} defaultValue={course?.minAttendancePercent ?? ''} placeholder="Use platform setting" />
            </label>
            <label>
              Unlock after finishing PDFs in
              <select name="prerequisiteCourseId" defaultValue={course?.prerequisiteCourseId ?? ''}>
                <option value="">No prerequisite course</option>
                {courses.filter(item => item.id !== course?.id && ((item.published && !item.archived) || item.id === course?.prerequisiteCourseId))
                  .map(item => <option key={item.id} value={item.id}>{item.title}</option>)}
              </select>
            </label>
            {course && (
              <label>
                Workflow status
                <select name="status" value={statusField} onChange={e => setStatusField(e.target.value as 'DRAFT' | 'REVIEW' | 'PUBLISHED' | 'ARCHIVED')}>
                  <option value="DRAFT">Draft</option>
                  <option value="REVIEW">In review</option>
                  <option value="PUBLISHED">Published</option>
                  <option value="ARCHIVED">Archived</option>
                </select>
              </label>
            )}
          </div>
          <div className="actions">
            <label className="radio"><input name="strictDays" type="checkbox" defaultChecked={course?.strictDays ?? true} /> Mandatory sequential daily locking (Day N+1 locks until Day N complete)</label>
            <label className="radio"><input name="enrollmentOpen" type="checkbox" defaultChecked={course?.enrollmentOpen ?? true} /> Enrollment open</label>
            <label className="radio"><input name="publicVisible" type="checkbox" defaultChecked={course?.publicVisible ?? true} /> Public catalog visibility</label>
          </div>
          {!course && <small>New courses always start in <strong>Draft</strong> status. Add lessons or course resources, preview, and then publish.</small>}
        </fieldset>

        <fieldset className="editor-group">
          <legend>Completion & certificate requirements</legend>
          <div className="actions">
            <label className="radio"><input name="requireAllLessons" type="checkbox" defaultChecked={course?.requireAllLessons ?? true} /> Require all published lessons</label>
            <label className="radio"><input name="requireRequiredQuizzes" type="checkbox" defaultChecked={course?.requireRequiredQuizzes ?? true} /> Require passing required quizzes</label>
            <label className="radio"><input name="requireAllAssignments" type="checkbox" defaultChecked={course?.requireAllAssignments ?? false} /> Require all assignments submitted</label>
          </div>
          <label>Completion notes<textarea name="completionNotes" rows={2} defaultValue={course?.completionNotes ?? ''} /></label>
        </fieldset>

        <button className="button primary" disabled={saving}>{saving ? 'Saving course…' : 'Save changes'}</button>
      </form>
    </details>
  );
}

function CourseBuilderCard({
  course,
  courses,
  admin,
  defaultEditOpen = false,
  onOpenStudio,
  onPreview,
}: {
  course: Course;
  courses: Course[];
  admin: boolean;
  defaultEditOpen?: boolean;
  onOpenStudio: (lessonId: string) => void;
  onPreview: (lessonId: string) => void;
}) {
  const cache = useQueryClient();
  const action = useAction();
  const [searchParams, setSearchParams] = useSearchParams();
  const [error, setError] = useState('');
  const [editOpen, setEditOpen] = useState(defaultEditOpen);
  const courseStatus = course.status ?? (course.archived ? 'ARCHIVED' : course.published ? 'PUBLISHED' : 'DRAFT');
  const statusLabel = courseStatus === 'PUBLISHED' ? 'Published' : courseStatus === 'REVIEW' ? 'In review' : courseStatus === 'ARCHIVED' ? 'Archived' : 'Draft';
  const resourcesOpen = (searchParams.get('resources') ?? '').split(',').filter(Boolean).includes(course.id);
  const setResourcesOpen = (open: boolean) => {
    setSearchParams(prev => {
      const cur = (prev.get('resources') ?? '').split(',').filter(Boolean);
      const already = cur.includes(course.id);
      if (open === already) return prev;
      const nextList = open ? Array.from(new Set([...cur, course.id])) : cur.filter(id => id !== course.id);
      const next = new URLSearchParams(prev);
      if (nextList.length) next.set('resources', nextList.join(','));
      else next.delete('resources');
      return next;
    }, { replace: true });
  };

  const reorderModules = async (index: number, delta: -1 | 1) => {
    const target = index + delta;
    if (target < 0 || target >= course.modules.length) return;
    const next = [...course.modules];
    const [moved] = next.splice(index, 1);
    next.splice(target, 0, moved);
    setError('');
    try {
      await send('/studio/courses/' + course.id + '/modules/reorder', 'POST', { moduleIds: next.map(m => m.id) });
      await invalidateCourseQueries(cache, course.id);
    } catch (err) {
      setError((err as Error).message);
    }
  };

  return (
    <article className="card stack">
      <div className="course-summary-row">
        <CourseThumbnail course={course} adminPreview className="admin-course-cover" />
        <div className="course-summary-body">
          <div className="actions">
            <h2><Link to={'/app/courses/' + course.id}>{course.title}</Link></h2>
            <span className="tag">{statusLabel}</span>
            {courseStatus !== 'ARCHIVED' && <span className="tag">{course.publicVisible === false ? 'Private enrollment only' : 'Catalog visible'}</span>}
            {course.strictDays && <span className="tag">Sequential days</span>}
            {course.level && <span className="tag">{course.level}</span>}
            {course.category && <span className="tag">{course.category}</span>}
          </div>
          <p>{course.description}</p>
          <small>
            {course.duration} days · {course.languages || 'English, Telugu'} · Release: {course.releaseMode}
            {course.createdBy?.name ? ' · Created by ' + course.createdBy.name : ''}
            {course.createdAt ? ' · Created ' + formatDate(course.createdAt) : ''}
            {' · ' + course.modules.length + ' modules · ' + course.modules.reduce((sum, module) => sum + module.lessons.length, 0) + ' lessons · ' + (course._count?.enrollments ?? 0) + ' enrolled'}
            {course.updatedAt ? ' · Updated ' + formatDate(course.updatedAt) : ''}
          </small>
          {admin && (
            <div className="actions spaced">
              <button type="button" className="button secondary" onClick={() => setEditOpen(v => !v)}><Save size={15} /> {editOpen ? 'Hide settings' : 'Edit course'}</button>
              {course.modules.some(module => module.lessons.length) ? <button type="button" className="button secondary" onClick={() => onPreview(course.modules.flatMap(module => module.lessons)[0].id)}><Eye size={15} /> Preview</button> : <button type="button" className="button secondary" onClick={() => setResourcesOpen(true)}><Eye size={15} /> Preview resources</button>}
              <button
                type="button"
                className="button primary"
                onClick={() => setResourcesOpen(!resourcesOpen)}
              >
                <Upload size={15} /> {resourcesOpen ? 'Hide PDF & Media Upload' : 'Upload PDF / Add Video'}
              </button>
              {courseStatus === 'DRAFT' && (
                <button
                  type="button"
                  className="button secondary"
                  disabled={action.pending}
                  onClick={() => action.run({ path: '/staff/courses/' + course.id, method: 'PATCH', data: { status: 'REVIEW', published: false } })}
                >
                  <Send size={15} /> Submit for review
                </button>
              )}
              {courseStatus === 'REVIEW' && (
                <button
                  type="button"
                  className="button secondary"
                  disabled={action.pending}
                  onClick={() => action.run({ path: '/staff/courses/' + course.id, method: 'PATCH', data: { status: 'DRAFT', published: false } })}
                >
                  Return to draft
                </button>
              )}
              {courseStatus !== 'ARCHIVED' && (
                <button
                  type="button"
                  className="button secondary"
                  disabled={action.pending}
                  onClick={() => action.run({
                    path: '/staff/courses/' + course.id,
                    method: 'PATCH',
                    data: course.published ? { published: false, status: 'DRAFT' } : { published: true, status: 'PUBLISHED' },
                  })}
                >
                  {course.published ? 'Unpublish course' : 'Publish course'}
                </button>
              )}
              <button
                type="button"
                className="button secondary"
                disabled={action.pending}
                onClick={() => action.run({
                  path: '/staff/courses/' + course.id,
                  method: 'PATCH',
                  data: course.archived ? { archived: false, status: 'DRAFT' } : { archived: true, status: 'ARCHIVED' },
                })}
              >
                <Archive size={15} /> {course.archived ? 'Restore course' : 'Archive course'}
              </button>
            </div>
          )}
        </div>
      </div>
      <Status error={error} />
      <Feedback action={action} />

      {!course.archived && <DayLearningSetupPanel course={course} admin={admin} />}

      {admin && (
        <>
          <CourseBuilderForm course={course} courses={courses} expanded={editOpen} onExpandedChange={setEditOpen} />
          <CourseResourcesPanel course={course} open={resourcesOpen} onToggle={setResourcesOpen} />
          {resourcesOpen && <LessonAutoAssessmentPanel courseId={course.id} admin={admin} />}
          {(!course.dayLearningPolicy || course.modules.some(module => module.lessons.some(lesson => !lesson.dayLearning || lesson.materialPlan))) && <details className="card expandable">
            <summary>Add weekly module</summary>
            <form
              className="form"
              onSubmit={e => {
                const d = formValues(e);
                action.run({
                  path: '/staff/courses/' + course.id + '/modules',
                  method: 'POST',
                  data: { title: String(d.get('title') ?? ''), position: Number(d.get('position')) },
                });
              }}
            >
              <label>Week title<input name="title" required /></label>
              <label>Week number<input type="number" name="position" required min={1} max={200}
                defaultValue={Math.max(0, ...course.modules.filter(module => !module.lessons.some(lesson => lesson.materialPlan)).map(module => module.position)) + 1} /></label>
              <button className="button primary" disabled={action.pending}>Add module</button>
            </form>
          </details>}
        </>
      )}

      {course.modules.map((module, idx) => (!course.dayLearningPolicy || !module.lessons.length || module.lessons.some(lesson => !lesson.dayLearning)) && (
        <ModuleCard
          key={module.id}
          course={course}
          module={module}
          index={idx}
          totalModules={course.modules.length}
          admin={admin}
          onMoveModule={delta => void reorderModules(idx, delta)}
          onOpenStudio={onOpenStudio}
          onPreview={onPreview}
        />
      ))}
    </article>
  );
}

function CourseResourcesPanel({ course, open, onToggle }: { course: Course; open: boolean; onToggle: (open: boolean) => void }) {
  const cache = useQueryClient();
  const query = useData<CourseResourceItem[]>('/studio/courses/' + course.id + '/resources');
  const [selectedFile, setSelectedFile] = useState<File | null>(null);
  const [title, setTitle] = useState('');
  const [description, setDescription] = useState('');
  const [language, setLanguage] = useState<'English' | 'Telugu' | 'Both'>('Both');
  const [lessonId, setLessonId] = useState('');
  const [learningDay, setLearningDay] = useState('');
  const [learningModuleId, setLearningModuleId] = useState('');
  const [kind, setKind] = useState<'LINK' | 'VIDEO'>('VIDEO');
  const [url, setUrl] = useState('');
  const [published, setPublished] = useState(true);
  const [downloadable, setDownloadable] = useState(true);
  const [progress, setProgress] = useState<number | null>(null);
  const [error, setError] = useState('');
  const [message, setMessage] = useState('');
  const [previewId, setPreviewId] = useState('');

  const allCourseLessons = course.modules.flatMap(m => m.lessons.map(l => ({ ...l, week: m.position })));

  const uploadFile = async () => {
    if (!selectedFile) return;
    setError('');
    setMessage('');
    setProgress(0);
    try {
      const fd = new FormData();
      fd.append('file', selectedFile);
      if (title.trim()) fd.append('title', title.trim());
      if (description.trim()) fd.append('description', description.trim());
      fd.append('language', language);
      if (lessonId) fd.append('lessonId', lessonId);
      if (!lessonId && learningDay) fd.append('learningDay', learningDay);
      if (!lessonId && learningModuleId) fd.append('learningModuleId', learningModuleId);
      fd.append('published', String(published));
      fd.append('downloadable', String(downloadable));
      const uploaded = await uploadWithProgress<{
        assessmentJob?: { deduplicated?: boolean; job?: unknown } | null;
        materialGeneration?: { jobId: string | null }[];
      }>('/studio/courses/' + course.id + '/resources/upload', fd, setProgress);
      setSelectedFile(null);
      setTitle('');
      setDescription('');
      setMessage(
        uploaded?.materialGeneration?.some(item => item.jobId) ? 'Uploaded resource. Review generation in Assessments.'
        : uploaded?.assessmentJob?.job && !uploaded.assessmentJob.deduplicated
          ? 'Uploaded resource and started automatic AI assessment generation.'
          : 'Uploaded resource.',
      );
      void cache.invalidateQueries();
    } catch (err) {
      setError((err as Error).message);
    } finally {
      window.setTimeout(() => setProgress(null), 800);
    }
  };

  const addLinkResource = async () => {
    setError('');
    setMessage('');
    try {
      await send('/studio/courses/' + course.id + '/resources', 'POST', {
        title: title.trim(),
        description: description.trim(),
        language,
        lessonId: lessonId || null,
        learningDay: !lessonId && learningDay ? Number(learningDay) : null,
        learningModuleId: !lessonId && learningModuleId ? learningModuleId : null,
        kind,
        url: url.trim(),
        published,
        downloadable,
      });
      setTitle('');
      setDescription('');
      setUrl('');
      setMessage('Added link resource.');
      void cache.invalidateQueries();
    } catch (err) {
      setError((err as Error).message);
    }
  };

  const replaceFile = async (resourceId: string, file: File) => {
    setError('');
    setMessage('');
    setProgress(0);
    try {
      const fd = new FormData();
      fd.append('file', file);
      await uploadWithProgress('/studio/resources/' + resourceId + '/replace', fd, setProgress);
      setMessage('Replaced course resource.');
      void cache.invalidateQueries();
    } catch (err) {
      setError((err as Error).message);
    } finally {
      window.setTimeout(() => setProgress(null), 800);
    }
  };

  return (
    <details className="card expandable" open={open}>
      <summary onClick={e => { e.preventDefault(); onToggle(!open); }}>Course & Lesson Resource Manager (Upload PDF, Images, Docs & YouTube URLs · {query.data?.length ?? 0})</summary>
      <div className="stack spaced">
        <div className="upload-panel">
          <div className="editor-columns">
            <label>Resource title<input value={title} onChange={e => setTitle(e.target.value)} placeholder="e.g. Week 1 Slides PDF or Lecture Video" /></label>
            <label>
              Associate with lesson (optional)
              <select value={lessonId} onChange={e => setLessonId(e.target.value)}>
                <option value="">Entire course</option>
                {allCourseLessons.map(l => <option key={l.id} value={l.id}>W{l.week} · Day {l.day} · {l.title}</option>)}
              </select>
            </label>
            {!lessonId && <label>Course day (optional)
              <input type="number" min={1} max={730} value={learningDay} onChange={event => setLearningDay(event.target.value)} />
            </label>}
            {!lessonId && course.modules.length > 0 && <label>Course module (optional)
              <select value={learningModuleId} onChange={event => setLearningModuleId(event.target.value)}>
                <option value="">No module assigned</option>
                {course.modules.map(module => <option key={module.id} value={module.id}>{module.title}</option>)}
              </select>
            </label>}
            <label>
              Language
              <select value={language} onChange={e => setLanguage(e.target.value as 'English' | 'Telugu' | 'Both')}>
                <option value="Both">Both (EN + TE)</option>
                <option value="English">English</option>
                <option value="Telugu">Telugu</option>
              </select>
            </label>
          </div>
          <label>Description<textarea rows={2} value={description} onChange={e => setDescription(e.target.value)} /></label>

          <div className="editor-columns">
            <label>
              Upload PDF, Image, Slide, Doc, or Video
              <input
                type="file"
                accept=".pdf,.doc,.docx,.ppt,.pptx,.jpg,.jpeg,.png,.webp,.mp4,.webm,.txt,.md,.csv"
                onChange={e => {
                  const f = e.target.files?.[0] ?? null;
                  setSelectedFile(f);
                  if (f && !title) setTitle(f.name.replace(/\.[^.]+$/, ''));
                }}
              />
            </label>
            <label>
              Or add YouTube / HTTPS Video / Link URL
              <input type="url" value={url} onChange={e => setUrl(e.target.value)} placeholder="https://www.youtube.com/watch?v=... or https://..." />
            </label>
            <label>
              URL Type
              <select value={kind} onChange={e => setKind(e.target.value as 'LINK' | 'VIDEO')}>
                <option value="VIDEO">YouTube / Video lecture</option>
                <option value="LINK">External HTTPS link</option>
              </select>
            </label>
          </div>

          <div className="actions">
            <label className="radio"><input type="checkbox" checked={published} onChange={e => setPublished(e.target.checked)} /> Published</label>
            <label className="radio"><input type="checkbox" checked={downloadable} onChange={e => setDownloadable(e.target.checked)} /> Downloadable</label>
            <button type="button" className="button primary" disabled={!selectedFile || progress !== null} onClick={() => void uploadFile()}>
              <Upload size={15} /> {progress !== null ? `Uploading ${progress}%…` : 'Upload file resource'}
            </button>
            <button type="button" className="button secondary" disabled={!title.trim() || !url.trim()} onClick={() => void addLinkResource()}>
              <Plus size={15} /> Add YouTube / URL resource
            </button>
          </div>
          {progress !== null && <progress className="meter" value={progress} max={100} />}
        </div>

        <Status error={error} message={message} />

        <Data query={query}>
          {items => items.length ? (
            <div className="stack">
              {items.map(r => {
                const hasStoredFile = Boolean(r.teachingFileId || r.fileName);
                const resolvedMime = r.teachingFile?.mime || r.mime || '';
                const resolvedName = r.teachingFile?.name || r.fileName || r.title;
                const resolvedBytes = r.teachingFile?.bytes ?? r.bytes ?? 0;
                const parsedYt = r.url ? videoSource(r.url) : null;
                const isPreview = previewId === r.id;
                return (
                  <article className="resource-card" key={r.id}>
                    <div className="resource-card-top">
                      <div>
                        <strong>{r.title}</strong>
                        {r.description && <p>{r.description}</p>}
                        <small>
                          {r.kind} · {r.language}
                          {r.lesson ? ` · W${r.lesson.module.position} Day ${r.lesson.day} (${r.lesson.title})` : r.learningDay ? ` · Day ${r.learningDay}` : ' · Course-wide'}
                          {resolvedBytes > 0 ? ` · ${(resolvedBytes / 1024).toFixed(1)} KB` : ''}
                          {r.url ? ` · ${r.url}` : ''}
                          {' · ' + (r.published ? 'Published' : 'Draft')}
                        </small>
                      </div>
                      <div className="actions">
                        {(hasStoredFile || parsedYt) && (
                          <button type="button" className="button secondary" onClick={() => setPreviewId(isPreview ? '' : r.id)}>
                            <Eye size={15} /> {isPreview ? 'Close' : 'Preview'}
                          </button>
                        )}
                        {hasStoredFile && (
                          <>
                            <button
                              type="button"
                              className="button secondary"
                              onClick={() => void downloadFromSignedLink('/studio/resources/' + r.id + '/link', resolvedName).catch(e => setError((e as Error).message))}
                            >
                              Download
                            </button>
                            <label className="button secondary file-replace-btn">
                              Replace
                              <input type="file" hidden accept=".pdf,.doc,.docx,.ppt,.pptx,.jpg,.jpeg,.png,.webp,.mp4,.webm,.txt,.md,.csv" onChange={e => { const f = e.target.files?.[0]; if (f) void replaceFile(r.id, f); }} />
                            </label>
                          </>
                        )}
                        <button
                          type="button"
                          className="button secondary"
                          onClick={() => {
                            if (!window.confirm('Delete "' + r.title + '"?')) return;
                            void send('/studio/resources/' + r.id, 'DELETE').then(() => void cache.invalidateQueries()).catch(e => setError((e as Error).message));
                          }}
                        >
                          Remove
                        </button>
                      </div>
                    </div>
                    {isPreview && (
                      <div className="resource-inline-preview">
                        {parsedYt ? (
                          <VideoLecturePlayer
                            lessonId={r.lessonId ?? ''}
                            sectionId={r.id}
                            title={r.title}
                            description={r.description}
                            url={r.url}
                            files={[]}
                            durationHint={0}
                            complete={false}
                            student={false}
                            onConfirmed={() => {}}
                          />
                        ) : hasStoredFile ? (
                          <AuthorizedFilePreview
                            linkPath={'/studio/resources/' + encodeURIComponent(r.id) + '/link'}
                            file={{
                              fileId: r.teachingFileId || r.id,
                              title: r.title,
                              description: r.description,
                              language: r.language,
                              download: r.downloadable,
                              visible: r.published,
                              mime: resolvedMime,
                              bytes: resolvedBytes,
                              name: resolvedName,
                            }}
                          />
                        ) : null}
                      </div>
                    )}
                  </article>
                );
              })}
            </div>
          ) : <p className="muted">No course-level resources added yet.</p>}
        </Data>
      </div>
    </details>
  );
}

function ModuleCard({
  course,
  module,
  index,
  totalModules,
  admin,
  onMoveModule,
  onOpenStudio,
  onPreview,
}: {
  course: Course;
  module: Module;
  index: number;
  totalModules: number;
  admin: boolean;
  onMoveModule: (delta: -1 | 1) => void;
  onOpenStudio: (lessonId: string) => void;
  onPreview: (lessonId: string) => void;
}) {
  const cache = useQueryClient();
  const action = useAction();
  const [searchParams, setSearchParams] = useSearchParams();
  const openWeeks = (searchParams.get('weeks') ?? '').split(',').filter(Boolean);
  const isWeekOpen = openWeeks.includes(module.id);
  const selected = searchParams.get('edit_' + module.id) ?? '';
  const select = (val: string) => {
    setSearchParams(prev => {
      const next = new URLSearchParams(prev);
      if (val) next.set('edit_' + module.id, val);
      else next.delete('edit_' + module.id);
      return next;
    }, { replace: true });
  };
  const setWeekOpen = (open: boolean) => {
    setSearchParams(prev => {
      const cur = (prev.get('weeks') ?? '').split(',').filter(Boolean);
      const already = cur.includes(module.id);
      if (open === already) return prev;
      const nextWeeks = open ? Array.from(new Set([...cur, module.id])) : cur.filter(id => id !== module.id);
      const next = new URLSearchParams(prev);
      if (nextWeeks.length) next.set('weeks', nextWeeks.join(','));
      else next.delete('weeks');
      return next;
    }, { replace: true });
  };
  const [newTitle, setNewTitle] = useState('');
  const [newDay, setNewDay] = useState(() => (module.lessons.at(-1)?.day ?? 0) + 1);
  const [newAi, setNewAi] = useState(false);
  const query = useData<Lesson>('/learning/lessons/' + selected, !!selected && selected !== 'new');

  const moveLesson = async (idx: number, delta: -1 | 1) => {
    const target = idx + delta;
    if (target < 0 || target >= module.lessons.length) return;
    const next = [...module.lessons];
    const originalDays = next.map(l => l.day);
    const [moved] = next.splice(idx, 1);
    next.splice(target, 0, moved);
    await send('/studio/modules/' + module.id + '/lessons/reorder', 'POST', {
      items: next.map((l, i) => ({ lessonId: l.id, day: originalDays[i] })),
    });
    void cache.invalidateQueries();
  };

  return (
    <details className="card expandable" open={isWeekOpen}>
      <summary onClick={e => { e.preventDefault(); setWeekOpen(!isWeekOpen); }}>
        <span>Week {module.position} · {module.title}</span>
        <span className="tag">{module.lessons.length} lessons</span>
      </summary>

      {admin && (
        <div className="actions spaced">
          <button type="button" className="button secondary" disabled={index === 0} onClick={() => onMoveModule(-1)}>
            <ArrowUp size={15} /> Move week up
          </button>
          <button type="button" className="button secondary" disabled={index === totalModules - 1} onClick={() => onMoveModule(1)}>
            <ArrowDown size={15} /> Move week down
          </button>
        </div>
      )}

      {admin && (
        <details className="card expandable spaced">
          <summary>Edit weekly syllabus</summary>
          <form
            className="form"
            onSubmit={e => {
              const d = formValues(e);
              action.run({
                path: '/staff/modules/' + module.id,
                method: 'PATCH',
                data: { title: String(d.get('title') ?? ''), position: Number(d.get('position')) },
              });
            }}
          >
            <label>Week title<input name="title" required defaultValue={module.title} /></label>
            <label>Week number<input type="number" name="position" required min={1} max={200} defaultValue={module.position} /></label>
            <button className="button primary" disabled={action.pending}>Save week</button>
          </form>
        </details>
      )}

      <div className="list spaced">
        {module.lessons.map((lesson, lIdx) => (
          <div className="list-row" key={lesson.id}>
            <div>
              <Link to={'/app/lessons/' + lesson.id}>Day {lesson.day} · {lesson.title}</Link>
              <small>
                Status: {lesson.visible ? 'Published' : lesson.draftState || 'Draft'}
                {lesson.aiGenerated ? ' · AI-generated draft' : ''}
                {lesson._count ? ` · ${lesson._count.files ?? 0} files · ${lesson._count.assignments} assignments · ${lesson._count.quizzes} quizzes` : ''}
              </small>
            </div>
            <div className="actions">
              <button type="button" className="icon-button" aria-label="Move lesson up" disabled={lIdx === 0} onClick={() => void moveLesson(lIdx, -1)}><ArrowUp size={15} /></button>
              <button type="button" className="icon-button" aria-label="Move lesson down" disabled={lIdx === module.lessons.length - 1} onClick={() => void moveLesson(lIdx, 1)}><ArrowDown size={15} /></button>
              <button type="button" className="button primary" onClick={() => onOpenStudio(lesson.id)}>Open studio</button>
              <button type="button" className="button secondary" onClick={() => onPreview(lesson.id)}><Eye size={15} /> Preview</button>
              <button type="button" className="button secondary" onClick={() => select(selected === lesson.id ? '' : lesson.id)}>Edit lesson</button>
            </div>
          </div>
        ))}
      </div>

      <div className="actions spaced">
        <button type="button" className="button secondary" onClick={() => select(selected === 'new' ? '' : 'new')}>
          <Plus size={15} /> Add studio lesson
        </button>
      </div>

      {selected === 'new' && (
        <div className="card form spaced">
          <h3>Create new studio lesson</h3>
          <div className="editor-columns">
            <label>Lesson title<input value={newTitle} onChange={e => setNewTitle(e.target.value)} placeholder="e.g. Introduction to Prompting" /></label>
            <label>Day number<input type="number" min={1} max={730} value={newDay} onChange={e => setNewDay(Number(e.target.value))} /></label>
          </div>
          <label className="radio"><input type="checkbox" checked={newAi} onChange={e => setNewAi(e.target.checked)} /> Mark as AI-generated material (requires approval before publishing)</label>
          <button
            type="button"
            className="button primary"
            disabled={!newTitle.trim()}
            onClick={async () => {
              const created = await send<{ id: string }>('/studio/modules/' + module.id + '/days', 'POST', {
                title: newTitle.trim(),
                day: newDay,
                aiGenerated: newAi,
                requiresApproval: newAi,
              });
              setNewTitle('');
              void cache.invalidateQueries();
              onOpenStudio(created.id);
            }}
          >
            Create & open studio
          </button>
        </div>
      )}

      {selected && selected !== 'new' && (
        <Data query={query}>
          {lesson => <LegacyLessonEditor key={lesson.id} module={module} lesson={lesson} />}
        </Data>
      )}
    </details>
  );
}

function LegacyLessonEditor({ module, lesson }: { module: Module; lesson?: Lesson }) {
  const action = useAction();
  const initial = useRef<ReturnType<typeof readLessonFields> | null>(null);
  return (
    <>
      <details className="card expandable editor spaced" open>
        <summary>{lesson ? 'Edit day ' + lesson.day : 'New lesson'}</summary>
        <form
          className="form"
          ref={form => {
            if (form && initial.current === null) initial.current = readLessonFields(new FormData(form), lesson?.content);
          }}
          onSubmit={event => {
            const data = formValues(event);
            const content = readLessonFields(data, lesson?.content);
            const contentEdits = Object.fromEntries(Object.entries(content)
              .filter(([key, value]) => JSON.stringify(value) !== JSON.stringify(initial.current?.[key as keyof typeof content]))
              .map(([key, value]) => [key, value ?? null]));
            void action.runAsync({
              path: lesson ? '/staff/lessons/' + lesson.id : '/staff/modules/' + module.id + '/lessons',
              method: lesson ? 'PATCH' : 'POST',
              data: {
                title: String(data.get('title') ?? ''),
                day: Number(data.get('day')),
                ...(lesson ? { contentEdits } : { content }),
              },
            }).then(() => { initial.current = content; }, () => {
              // The mutation displays the server validation error next to the form.
            });
          }}
        >
          <label>Title<input name="title" required defaultValue={lesson?.title} /></label>
          <label>Day<input name="day" type="number" min={1} max={730} required defaultValue={lesson?.day} /></label>
          <LessonFields content={lesson?.content} />
          <button className="button primary" disabled={action.pending}>Save changes</button>
          <Feedback action={action} />
        </form>
      </details>
      {lesson && <LessonActivities lessonId={lesson.id} />}
    </>
  );
}

export function LessonActivities({ lessonId }: { lessonId: string }) {
  const suffix = '?lessonId=' + encodeURIComponent(lessonId);
  const [open, setOpen] = useState(false);
  const assignments = useData<Assignment[]>('/staff/assignments' + suffix, open);
  const quizzes = useData<StaffQuiz[]>('/staff/quizzes' + suffix, open);
  return (
    <details className="card expandable" onToggle={event => setOpen(event.currentTarget.open)}>
      <summary>Lesson assignments and quiz questions</summary>
      {open && (
        <>
          <Data query={assignments}>
            {items => (
              <>
                {items.map(item => <StudioAssignmentForm key={item.id} assignment={item} />)}
                <StudioAssignmentForm lessonId={lessonId} />
              </>
            )}
          </Data>
          <Data query={quizzes}>
            {items => (
              <>
                {items.map(item => <StudioQuizForm key={item.id} quiz={item} />)}
                <StudioQuizForm lessonId={lessonId} />
              </>
            )}
          </Data>
        </>
      )}
    </details>
  );
}

function StudioAssignmentForm({ assignment, lessonId }: { assignment?: Assignment; lessonId?: string }) {
  const action = useAction();
  return (
    <details className="card expandable editor">
      <summary>{assignment ? 'Edit assignment · ' + assignment.title : 'Create assignment'}</summary>
      <form
        className="form"
        onSubmit={e => {
          const d = formValues(e);
          action.run({
            path: assignment ? '/staff/assignments/' + assignment.id : '/staff/lessons/' + lessonId + '/assignments',
            method: assignment ? 'PATCH' : 'POST',
            data: {
              title: String(d.get('title') ?? ''),
              instructions: String(d.get('instructions') ?? ''),
              instructionsTe: String(d.get('instructionsTe') ?? '').trim() || null,
              maxMarks: Number(d.get('maxMarks')),
              dueAt: d.get('dueAt') ? new Date(String(d.get('dueAt'))).toISOString() : null,
            },
          });
        }}
      >
        <label>Title<input name="title" required defaultValue={assignment?.title} /></label>
        <label>Instructions (English)<textarea required name="instructions" rows={3} defaultValue={assignment?.instructions ?? ''} /></label>
        <label>Instructions (Telugu)<textarea name="instructionsTe" lang="te" rows={3} defaultValue={assignment?.instructionsTe ?? ''} /></label>
        <label>Maximum marks<input type="number" name="maxMarks" min={1} max={1000} required defaultValue={assignment?.maxMarks ?? 100} /></label>
        <button className="button primary" disabled={action.pending}>Save changes</button>
        <Feedback action={action} />
      </form>
    </details>
  );
}

function StudioQuizForm({ quiz, lessonId }: { quiz?: StaffQuiz; lessonId?: string }) {
  const action = useAction();
  const saved: QuestionForm[] | undefined = quiz?.questions.map(q => ({
    text: q.text,
    explanation: q.explanation,
    difficulty: q.difficulty,
    options: q.options.map(o => o.text),
    correct: q.options.findIndex(o => o.correct),
  }));
  const [questions, setQuestions] = useState<QuestionForm[]>(() => saved ?? [blankQuestion(), blankQuestion(), blankQuestion()]);
  return (
    <details className="card expandable editor">
      <summary>{quiz ? quiz.title + ' · ' + quiz.questions.length + ' questions' : 'Create assessment'}</summary>
      <form
        className="form"
        onSubmit={e => {
          const d = formValues(e);
          action.run({
            path: quiz ? '/staff/quizzes/' + quiz.id : '/staff/lessons/' + lessonId + '/quizzes',
            method: quiz ? 'PATCH' : 'POST',
            data: {
              title: String(d.get('title') ?? ''),
              durationSeconds: Number(d.get('durationSeconds') || 600),
              passPercent: Number(d.get('passPercent') || 70),
              maxAttempts: Number(d.get('maxAttempts') || 3),
              required: d.get('required') === 'on',
              questions,
            },
          });
        }}
      >
        <label>Title<input name="title" required defaultValue={quiz?.title} /></label>
        <div className="editor-columns">
          <label>Time limit (seconds)<input name="durationSeconds" type="number" min={30} max={14400} required defaultValue={quiz?.durationSeconds ?? 600} /></label>
          <label>Pass percentage<input name="passPercent" type="number" min={1} max={100} required defaultValue={quiz?.passPercent ?? 70} /></label>
          <label>Maximum attempts<input name="maxAttempts" type="number" min={1} max={20} required defaultValue={quiz?.maxAttempts ?? 3} /></label>
        </div>
        <label className="radio"><input name="required" type="checkbox" defaultChecked={quiz?.required} />Required for certification</label>
        <QuizFields questions={questions} onChange={setQuestions} />
        <button className="button primary" disabled={action.pending}>Save changes</button>
        <Feedback action={action} />
      </form>
    </details>
  );
}

export function LessonStudioWorkspace({
  lessonId,
  admin,
  onPreview,
}: {
  lessonId: string;
  admin: boolean;
  onPreview: () => void;
}) {
  const cache = useQueryClient();
  const query = useData<StudioEditorData>('/studio/lessons/' + lessonId + '/editor');
  const [title, setTitle] = useState('');
  const [day, setDay] = useState(1);
  const [aiGenerated, setAiGenerated] = useState(false);
  const [sections, setSections] = useState<Section[]>([]);
  const [activeId, setActiveId] = useState('');
  const [addKind, setAddKind] = useState<SectionKind>('Introduction');
  const [reviewNotes, setReviewNotes] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [message, setMessage] = useState('');
  const [videoCheckMsg, setVideoCheckMsg] = useState('');
  const [prereqLessonId, setPrereqLessonId] = useState('');
  const [minScore, setMinScore] = useState('');
  const [reqApproval, setReqApproval] = useState(false);

  useEffect(() => {
    if (!query.data) return;
    setTitle(query.data.lesson.title);
    setDay(query.data.lesson.day);
    setAiGenerated(query.data.lesson.aiGenerated);
    setSections(query.data.sections);
    setActiveId(cur => (query.data.sections.some(s => s.id === cur) ? cur : query.data.sections[0]?.id ?? ''));
  }, [query.data]);

  if (query.isPending) return <div className="skeleton" aria-label="Loading lesson studio" />;
  if (query.error) return <Status error={query.error.message} />;
  if (!query.data) return null;

  const data = query.data;
  const activeSection = sections.find(s => s.id === activeId) ?? sections[0] ?? null;
  const liveReadiness = assessSectionReadiness(sections, data.quizzes, data.assignments, data.files);

  const updateSection = (id: string, patch: Partial<Section>) => {
    setSections(prev => prev.map(s => (s.id === id ? { ...s, ...patch } : s)));
  };

  const moveSection = (index: number, delta: -1 | 1) => {
    const target = index + delta;
    if (target < 0 || target >= sections.length) return;
    const next = [...sections];
    const [moved] = next.splice(index, 1);
    next.splice(target, 0, moved);
    setSections(next);
  };

  const addSection = () => {
    const created: Section = {
      id: makeUuid(),
      kind: addKind,
      title: addKind,
      en: '',
      te: '',
      required: ['Introduction', 'English theory', 'Practical demonstration', 'Video lecture', 'PDF notes', 'Quiz', 'Assignment', 'Summary'].includes(addKind),
      url: '',
      duration: 0,
      files: [],
      approval: addKind === 'Assignment',
      minMarks: 0,
      aiGenerated,
    };
    setSections(prev => [...prev, created]);
    setActiveId(created.id);
  };

  const saveDraft = async (): Promise<boolean> => {
    setBusy(true);
    setError('');
    setMessage('');
    try {
      await send('/studio/lessons/' + lessonId + '/draft', 'PUT', {
        title,
        day,
        aiGenerated,
        requiresApproval: aiGenerated,
        sections,
        revision: data.revision,
      });
      setMessage('Saved draft version.');
      await cache.invalidateQueries();
      return true;
    } catch (err) {
      setError((err as Error).message);
      return false;
    } finally {
      setBusy(false);
    }
  };

  const publishAction = async (action: 'REVIEW' | 'APPROVED' | 'CHANGES_REQUESTED' | 'PUBLISHED' | 'UNPUBLISHED') => {
    setBusy(true);
    setError('');
    setMessage('');
    try {
      if (action === 'REVIEW') {
        const saved = await saveDraft();
        if (!saved) return;
      }
      await send('/studio/publication', 'POST', { lessonIds: [lessonId], action, notes: reviewNotes });
      setMessage('Workflow state updated to ' + action + '.');
      setReviewNotes('');
      await cache.invalidateQueries();
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  };

  const attachFileToSection = (file: TeachingFileMeta) => {
    if (!activeSection) return;
    if (activeSection.files.some(f => f.fileId === file.id)) return;
    updateSection(activeSection.id, {
      files: [
        ...activeSection.files,
        {
          fileId: file.id,
          title: file.title || file.name,
          description: file.description,
          language: file.language,
          download: file.downloadable,
          visible: file.published,
        },
      ],
    });
    setMessage(`Attached "${file.title || file.name}" to ${activeSection.title}. Remember to Save Draft.`);
  };

  return (
    <div className="stack">
      <section className="card studio-header">
        <div className="list-row">
          <div>
            <div className="actions">
              <h2>Day {day} · {title}</h2>
              <span className="tag">{data.visible ? 'PUBLISHED' : data.state}</span>
              {aiGenerated && <span className="tag">AI-generated (approval required)</span>}
            </div>
            <small>Storage: {data.storageMode} · {sections.length} sections · {data.files.length} files · {data.quizzes} quizzes · {data.assignments} assignments</small>
          </div>
          <div className="actions">
            <button type="button" className="button secondary" onClick={onPreview}>
              <Eye size={16} /> Preview student view
            </button>
            <button type="button" className="button primary" disabled={busy} onClick={() => void saveDraft()}>
              <Save size={16} /> Save draft
            </button>
          </div>
        </div>

        <div className="editor-columns spaced">
          <label>Lesson title<input value={title} onChange={e => setTitle(e.target.value)} /></label>
          <label>Day number<input type="number" min={1} max={730} value={day} onChange={e => setDay(Number(e.target.value))} /></label>
          <label className="radio"><input type="checkbox" checked={aiGenerated} onChange={e => setAiGenerated(e.target.checked)} /> AI-generated educational content (must be approved before publish)</label>
        </div>

        <div className="workflow-bar spaced">
          <input
            value={reviewNotes}
            onChange={e => setReviewNotes(e.target.value)}
            placeholder="Optional review / approval notes…"
          />
          <button type="button" className="button secondary" disabled={busy || !liveReadiness.ready} onClick={() => void publishAction('REVIEW')}>
            <Send size={15} /> Submit for review
          </button>
          <button type="button" className="button secondary" disabled={busy || data.state !== 'REVIEW'} onClick={() => void publishAction('APPROVED')}>
            <CheckCircle2 size={15} /> Approve
          </button>
          <button type="button" className="button secondary" disabled={busy || data.state === 'DRAFT'} onClick={() => void publishAction('CHANGES_REQUESTED')}>
            Request changes
          </button>
          {admin && (
            <>
              <button type="button" className="button primary" disabled={busy || data.state !== 'APPROVED'} onClick={() => void publishAction('PUBLISHED')}>
                <Rocket size={15} /> Publish
              </button>
              {data.visible && (
                <button type="button" className="button secondary" disabled={busy} onClick={() => void publishAction('UNPUBLISHED')}>
                  Unpublish
                </button>
              )}
            </>
          )}
        </div>
        <Status error={error} message={message} />
      </section>

      <div className="studio-grid">
        <aside className="card stack studio-sidebar">
          <h3>Lesson Sections</h3>
          <div className="stack">
            {sections.map((sec, idx) => (
              <div
                key={sec.id}
                className={'studio-sec-item ' + (activeSection?.id === sec.id ? 'active' : '')}
              >
                <button type="button" className="studio-sec-btn" onClick={() => setActiveId(sec.id)}>
                  <strong>{idx + 1}. {sec.title}</strong>
                  <small>{sec.kind} · {sec.required ? 'Mandatory' : 'Optional'}</small>
                </button>
                <div className="studio-sec-controls">
                  <button type="button" className="icon-button" aria-label="Move section up" disabled={idx === 0} onClick={() => moveSection(idx, -1)}><ArrowUp size={14} /></button>
                  <button type="button" className="icon-button" aria-label="Move section down" disabled={idx === sections.length - 1} onClick={() => moveSection(idx, 1)}><ArrowDown size={14} /></button>
                  <button
                    type="button"
                    className="icon-button"
                    aria-label="Remove section"
                    onClick={() => setSections(prev => prev.filter(item => item.id !== sec.id))}
                  >
                    <Trash2 size={14} />
                  </button>
                </div>
              </div>
            ))}
          </div>

          <div className="studio-add-sec">
            <select value={addKind} onChange={e => setAddKind(e.target.value as SectionKind)}>
              {canonicalSectionKinds.map(k => <option key={k} value={k}>{k}</option>)}
            </select>
            <button type="button" className="button secondary" onClick={addSection}>
              <Plus size={15} /> Add section
            </button>
          </div>

          <div className="readiness-box">
            <h4>Content Readiness Checklist</h4>
            <ul className="readiness-list">
              {liveReadiness.checks.map(chk => (
                <li key={chk.key} className={chk.passed ? 'ok' : 'fail'}>
                  {chk.passed ? <CheckCircle2 size={15} /> : <XCircle size={15} />}
                  <div>
                    <strong>{chk.label}</strong>
                    <small>{chk.detail}</small>
                  </div>
                </li>
              ))}
            </ul>
            {!liveReadiness.ready && (
              <p className="status status-error">{liveReadiness.issues.join(' ')}</p>
            )}
          </div>
        </aside>

        <div className="stack">
          <PersonalContentManager lessonId={lessonId} files={data.files} onAttachToSection={attachFileToSection} />
          {activeSection ? (
            <section className="card stack">
              <div className="editor-columns">
                <label>
                  Section title
                  <input value={activeSection.title} onChange={e => updateSection(activeSection.id, { title: e.target.value })} />
                </label>
                <label>
                  Section type
                  <select value={activeSection.kind} onChange={e => updateSection(activeSection.id, { kind: e.target.value as SectionKind })}>
                    {canonicalSectionKinds.map(k => <option key={k} value={k}>{k}</option>)}
                  </select>
                </label>
              </div>
              <div className="actions">
                <label className="radio">
                  <input
                    type="checkbox"
                    checked={activeSection.required}
                    onChange={e => updateSection(activeSection.id, { required: e.target.checked })}
                  />
                  Mandatory (student must complete this section before next section unlocks)
                </label>
              </div>

              {sectionCategory(activeSection.kind) === 'video' && (
                <div className="editor-group">
                  <div className="editor-columns">
                    <label>
                      YouTube video, YouTube playlist, or HTTPS MP4 URL
                      <input
                        value={activeSection.url}
                        onChange={e => updateSection(activeSection.id, { url: e.target.value })}
                        placeholder="https://www.youtube.com/watch?v=... or playlist URL"
                      />
                    </label>
                    <label>
                      Estimated duration (seconds)
                      <input
                        type="number"
                        min={0}
                        max={86400}
                        value={activeSection.duration}
                        onChange={e => updateSection(activeSection.id, { duration: Number(e.target.value) })}
                      />
                    </label>
                  </div>
                  <div className="actions">
                    <button
                      type="button"
                      className="button secondary"
                      onClick={async () => {
                        setVideoCheckMsg('');
                        try {
                          const res = await send<{ status: string; warning?: string; title?: string }>('/studio/videos/inspect', 'POST', { url: activeSection.url });
                          setVideoCheckMsg(res.warning ? res.warning : 'Video link verified' + (res.title ? ': ' + res.title : '.'));
                        } catch (err) {
                          setVideoCheckMsg((err as Error).message);
                        }
                      }}
                    >
                      Verify video link
                    </button>
                    {videoCheckMsg && <small>{videoCheckMsg}</small>}
                  </div>
                </div>
              )}

              {sectionCategory(activeSection.kind) === 'assignment' && (
                <div className="editor-group">
                  <div className="editor-columns">
                    <label className="radio">
                      <input
                        type="checkbox"
                        checked={activeSection.approval}
                        onChange={e => updateSection(activeSection.id, { approval: e.target.checked })}
                      />
                      Require faculty grading approval before unlocking next lesson
                    </label>
                    <label>
                      Minimum required marks
                      <input
                        type="number"
                        min={0}
                        max={1000}
                        value={activeSection.minMarks}
                        onChange={e => updateSection(activeSection.id, { minMarks: Number(e.target.value) })}
                      />
                    </label>
                  </div>
                </div>
              )}

              <RichEditor
                label="English content"
                language="en"
                value={activeSection.en}
                onChange={val => updateSection(activeSection.id, { en: val })}
                files={data.files}
                rows={9}
              />

              <RichEditor
                label="Telugu content (తెలుగు)"
                language="te"
                value={activeSection.te}
                onChange={val => updateSection(activeSection.id, { te: val })}
                files={data.files}
                rows={9}
              />

              <div className="editor-group">
                <strong>Attached files in this section ({activeSection.files.length})</strong>
                {activeSection.files.length ? (
                  <div className="stack">
                    {activeSection.files.map((f, fIdx) => (
                      <div className="list-row" key={f.fileId}>
                        <div>
                          <strong>{f.title}</strong>
                          <small>{f.language} · {f.visible ? 'Visible' : 'Hidden'} · {f.download ? 'Downloadable' : 'View only'}</small>
                        </div>
                        <div className="actions">
                          <label className="radio">
                            <input
                              type="checkbox"
                              checked={f.download}
                              onChange={e => updateSection(activeSection.id, {
                                files: activeSection.files.map((item, i) => (i === fIdx ? { ...item, download: e.target.checked } : item)),
                              })}
                            />
                            Allow download
                          </label>
                          <label className="radio">
                            <input
                              type="checkbox"
                              checked={f.visible}
                              onChange={e => updateSection(activeSection.id, {
                                files: activeSection.files.map((item, i) => (i === fIdx ? { ...item, visible: e.target.checked } : item)),
                              })}
                            />
                            Visible
                          </label>
                          <button
                            type="button"
                            className="button secondary"
                            onClick={() => updateSection(activeSection.id, {
                              files: activeSection.files.filter((_, i) => i !== fIdx),
                            })}
                          >
                            Remove
                          </button>
                        </div>
                      </div>
                    ))}
                  </div>
                ) : (
                  <small>Use “Attach to section” in Personal Content Upload System below to link PDFs, slides, images, or videos to this section.</small>
                )}
              </div>
            </section>
          ) : (
            <Empty>Add a section on the left to start authoring this lesson.</Empty>
          )}

          <LessonAutoAssessmentPanel lessonId={lessonId} admin={admin} />

          <LessonActivities lessonId={lessonId} />

          <details className="card expandable">
            <summary><Lock size={16} /> Unlock Prerequisites ({data.prerequisites.length})</summary>
            <div className="stack spaced">
              <div className="editor-columns">
                <label>
                  Prerequisite lesson
                  <select value={prereqLessonId} onChange={e => setPrereqLessonId(e.target.value)}>
                    <option value="">Select prerequisite lesson…</option>
                    {data.courseLessons.map(l => <option key={l.id} value={l.id}>Day {l.day} · {l.title}</option>)}
                  </select>
                </label>
                <label>Minimum quiz score (%)<input type="number" min={0} max={100} value={minScore} onChange={e => setMinScore(e.target.value)} placeholder="Optional" /></label>
              </div>
              <label className="radio"><input type="checkbox" checked={reqApproval} onChange={e => setReqApproval(e.target.checked)} /> Require faculty assignment approval on prerequisite lesson</label>
              <button
                type="button"
                className="button secondary"
                disabled={!prereqLessonId}
                onClick={async () => {
                  const next = [
                    ...data.prerequisites.map(p => ({
                      prerequisiteLessonId: p.prerequisiteLessonId,
                      requireCompletion: p.requireCompletion,
                      minQuizScore: p.minQuizScore,
                      requireAssignmentApproval: p.requireAssignmentApproval,
                    })),
                    {
                      prerequisiteLessonId: prereqLessonId,
                      requireCompletion: true,
                      minQuizScore: minScore ? Number(minScore) : null,
                      requireAssignmentApproval: reqApproval,
                    },
                  ];
                  await send('/studio/lessons/' + lessonId + '/prerequisites', 'PUT', next);
                  setPrereqLessonId('');
                  void cache.invalidateQueries();
                }}
              >
                Add prerequisite
              </button>
              {data.prerequisites.map(p => (
                <div className="list-row" key={p.id}>
                  <span>Day {p.prerequisiteLesson.day} · {p.prerequisiteLesson.title} {p.minQuizScore != null ? `(>= ${p.minQuizScore}% quiz)` : ''}</span>
                  <button
                    type="button"
                    className="button secondary"
                    onClick={async () => {
                      const next = data.prerequisites.filter(item => item.id !== p.id).map(item => ({
                        prerequisiteLessonId: item.prerequisiteLessonId,
                        requireCompletion: item.requireCompletion,
                        minQuizScore: item.minQuizScore,
                        requireAssignmentApproval: item.requireAssignmentApproval,
                      }));
                      await send('/studio/lessons/' + lessonId + '/prerequisites', 'PUT', next);
                      void cache.invalidateQueries();
                    }}
                  >
                    Remove
                  </button>
                </div>
              ))}
            </div>
          </details>

          <details className="card expandable">
            <summary><History size={16} /> Version History & Approvals ({data.versions.length})</summary>
            <div className="stack spaced">
              {data.approvals.length > 0 && (
                <div className="stack">
                  <strong>Approval log</strong>
                  {data.approvals.map(a => (
                    <div className="list-row" key={a.id}>
                      <div>
                        <strong>{a.status}</strong> by {a.actor.name} ({a.actor.roleName.toLowerCase()})
                        {a.notes && <small>{a.notes}</small>}
                      </div>
                      <small>{formatDate(a.createdAt)}</small>
                    </div>
                  ))}
                </div>
              )}
              {data.versions.map(v => (
                <div className="list-row" key={v.id}>
                  <div><strong>{v.action}</strong><small>{formatDate(v.createdAt)}</small></div>
                  <button
                    type="button"
                    className="button secondary"
                    onClick={async () => {
                      await send('/studio/lessons/' + lessonId + '/versions/' + v.id + '/restore', 'POST');
                      setMessage('Restored version into draft.');
                      void cache.invalidateQueries();
                    }}
                  >
                    Restore version
                  </button>
                </div>
              ))}
            </div>
          </details>
        </div>
      </div>
    </div>
  );
}

export function StudentPreviewModal({ lessonId, onClose }: { lessonId: string; onClose: () => void }) {
  const query = useData<StudioEditorData>('/studio/lessons/' + lessonId + '/editor');
  const [language, setLanguage] = useState<'en' | 'te'>('en');
  const [tabIdx, setTabIdx] = useState(0);

  return (
    <div className="modal-backdrop" role="dialog" aria-modal="true" aria-label="Student view preview">
      <div className="modal-sheet card stack">
        <div className="list-row">
          <div>
            <strong>Student View Preview</strong>
            {query.data && <small>Day {query.data.lesson.day} · {query.data.lesson.title} ({query.data.state})</small>}
          </div>
          <div className="actions">
            <div className="segmented">
              <button type="button" aria-pressed={language === 'en'} onClick={() => setLanguage('en')}>English</button>
              <button type="button" aria-pressed={language === 'te'} onClick={() => setLanguage('te')}>తెలుగు</button>
            </div>
            <button type="button" className="icon-button" aria-label="Close preview" onClick={onClose}><X size={18} /></button>
          </div>
        </div>

        <Data query={query}>
          {data => {
            const step = data.sections[tabIdx] ?? data.sections[0];
            if (!step) return <Empty>No sections in this draft yet.</Empty>;
            const bodyText = language === 'te' ? (step.te || step.en) : (step.en || step.te);
            const fileMap = new Map(data.files.map(f => [f.id, f]));
            const resolvedFiles = step.files.filter(f => f.visible).map(f => {
              const meta = fileMap.get(f.fileId);
              return { ...f, mime: meta?.mime, bytes: meta?.bytes, name: meta?.name };
            });

            return (
              <div className="stack">
                <div className="tabs">
                  {data.sections.map((s, idx) => (
                    <button key={s.id} type="button" aria-pressed={idx === tabIdx} onClick={() => setTabIdx(idx)}>
                      {s.title} {s.required ? '*' : ''}
                    </button>
                  ))}
                </div>
                <div className="card prose">
                  <h2>{step.title}</h2>
                  {sectionCategory(step.kind) === 'video' && (
                    <VideoLecturePlayer
                      lessonId={lessonId}
                      sectionId={step.id}
                      title={step.title}
                      description={bodyText}
                      url={step.url}
                      files={resolvedFiles}
                      durationHint={step.duration}
                      complete={false}
                      student={false}
                      onConfirmed={() => {}}
                    />
                  )}
                  <RichRenderer content={bodyText} language={language} />
                  {resolvedFiles.length > 0 && <PdfResourceDeck files={resolvedFiles} />}
                </div>
              </div>
            );
          }}
        </Data>
      </div>
    </div>
  );
}
