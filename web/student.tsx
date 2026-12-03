import { useEffect, useId, useRef, useState } from 'react';
import { Award, Bookmark, BookOpen, Bot, Check, ClipboardCheck, Download, HelpCircle, Lock, Maximize, Minimize, NotebookPen, Play, X } from 'lucide-react';
import { Link, Route, Routes, useLocation, useNavigate, useParams, useSearchParams } from 'react-router-dom';
import { useQueryClient } from '@tanstack/react-query';
import { isReadingFile, isReadingSection, sectionCategory, sectionDisplayTitle } from '../shared/studio';
import {
  download,
  formatDate,
  invalidateCourseQueries,
  saveFile,
  send,
  unlockText,
  useAction,
  useData,
  type AccessState,
  type Assignment,
  type Attempt,
  type AvailableCourse,
  type Certificate,
  type Course,
  type CourseResourceItem,
  type Lesson,
  type LessonPathState,
  type PathStep,
  type Question,
  type Quiz,
  type StudentAssessmentStatus,
  type User,
} from './api';
import { AccessDenied, Data, Empty, Feedback, Heading, Meter, PageNotFound, Status, formValues } from './ui';
import { LessonPractice, LessonTheory, lessonHeading, lessonNotes, translated, type LessonLanguage } from './lesson-content';
import { RichRenderer } from './rich-renderer';
import { PdfResourceDeck, VideoLecturePlayer } from './studio-media';
import { CourseResourceList } from './course-resources';
import { CourseThumbnail } from './course-thumbnail';
import { StudentAssessmentCard } from './student-assessment';
import { DayLearningPage } from './day-learning';
import { AiTutorPanel, AskFacultyLessonSection, FacultyDoubtsPage, type LessonContext } from './tutor-panel';

type HistoryEntry = {
  lessonId: string;
  lastSection: string;
  note: string;
  visitedAt: string;
  lesson: { title: string; day: number; module: { position: number; title: string; courseId: string } };
};

const flatten = (courses: Course[]) => courses.flatMap(course => course.modules.flatMap(module => module.lessons));

export function Student({ courses, user }: { courses: Course[]; user: User }) {
  const [tutorOpen, setTutorOpen] = useState(false);
  const tutorId = useId();
  const [language, setLanguage] = useState<LessonLanguage>(() => localStorage.getItem('one-language') === 'te' ? 'te' : 'en');
  const historyQuery = useData<HistoryEntry[]>('/studio/history', true, 60000);
  const notesQuery = useData<HistoryEntry[]>('/studio/notes');
  const enrollmentStatus = useData<{ pending: number; locked?: number }>('/learning/enrollment-status', courses.length === 0, 60_000);
  const location = useLocation();
  const nextPath = location.pathname + location.search;

  const lessons = flatten(courses);
  const complete = lessons.filter(lesson => lesson.progress?.length);
  const available = lessons.filter(lesson => !lesson.progress?.length && !lesson.access?.locked);
  const lastVisited = historyQuery.data?.find(item => available.some(lesson => lesson.id === item.lessonId));
  const next = available.find(lesson => lesson.id === lastVisited?.lessonId) ?? available[0];
  const percent = lessons.length ? Math.round(100 * complete.length / lessons.length) : 0;

  return (
    <Routes>
      <Route
        index
        element={
          <>
            <Heading title={'Welcome, ' + user.name.split(' ')[0]} />

            <section className="dashboard-hero">
              <div>
                {next && <span>Day {next.day}</span>}
                <h2>{next?.title ?? (!courses.length ? 'No active enrollment' : !lessons.length ? 'Lessons coming soon' : complete.length === lessons.length ? 'All lessons completed' : 'Your next lessons are locked')}</h2>
                <p>
                  {next
                    ? (lastVisited?.lastSection ? 'Resume right where you paused.' : 'Continue with your next lesson.')
                    : !courses.length
                      ? 'You don’t have a course available to study yet. Check My courses for enrollment updates.'
                      : complete.length === lessons.length && lessons.length > 0
                        ? 'Review your courses and any remaining assignments or assessments.'
                        : 'Open your enrolled courses for lesson availability and release rules.'}
                </p>
                <div className="actions">
                  {next ? (
                    <Link
                      to={'/app/lessons/' + next.id + (lastVisited?.lastSection ? '?section=' + encodeURIComponent(lastVisited.lastSection) : '')}
                      className="button primary"
                    >
                      <Play size={16} /> Continue learning
                    </Link>
                  ) : !courses.length ? (
                    <Link to="/curriculum" className="button primary">View published courses</Link>
                  ) : (
                    <Link to="/app/courses" className="button primary">View enrolled courses</Link>
                  )}
                  <button type="button" className="button secondary" aria-expanded={tutorOpen} aria-controls={tutorId} onClick={() => setTutorOpen(open => !open)}>
                    <Bot size={16} aria-hidden="true" /> {tutorOpen ? 'Hide AI Tutor' : 'Ask AI Tutor'}
                  </button>
                </div>
              </div>
              {lessons.length > 0 && <div className="dashboard-progress">
                <strong>{percent}% complete</strong>
                <progress className="meter" aria-label="Overall lesson completion" value={complete.length} max={lessons.length} />
                <small>{complete.length} of {lessons.length} lessons completed</small>
              </div>}
            </section>

            <div id={tutorId} hidden={!tutorOpen}>
              {tutorOpen && <div className="spaced">
                <AiTutorPanel
                  courses={courses}
                  language={language}
                  onLanguageChange={val => {
                    localStorage.setItem('one-language', val);
                    setLanguage(val);
                  }}
                  onClose={() => setTutorOpen(false)}
                />
              </div>}
            </div>

            {!courses.length ? (
              <section className="card empty spaced">
                <BookOpen size={26} />
                <Data query={enrollmentStatus}>{({ pending, locked }) => pending > 0
                  ? <><h3>Waiting for course publication</h3><p>{pendingCourseMessage(pending)}</p></>
                  : locked ? <h3>Assigned courses are waiting for prerequisite PDFs to be finished.</h3>
                  : <><h3>You are not enrolled in any course yet.</h3><p>Browse published training programs or contact the training center to enroll.</p></>}
                </Data>
                <div className="actions spaced">
                  <Link to="/curriculum" className="button secondary">View published courses</Link>
                  <Link to="/contact" className="button secondary">Contact training center</Link>
                </div>
              </section>
            ) : (
              <>
                <UpcomingActivities />
                <div className="stack spaced">
                  {courses.map(course => {
                    const courseLessons = flatten([course]);
                    const courseDone = courseLessons.filter(l => l.progress?.length).length;
                    const coursePct = courseLessons.length ? Math.round(100 * courseDone / courseLessons.length) : 0;
                    const isCompleted = courseLessons.length > 0 && courseDone === courseLessons.length;
                    return (
                      <article className="card" key={course.id}>
                        <div className="course-summary-row">
                          <CourseThumbnail course={course} privatePreview={!course.publicVisible || !course.published} className="student-course-cover" />
                          <div className="course-summary-body">
                            <div className="actions">
                              <h2>{course.title}</h2>
                              <span className="tag">{isCompleted ? 'Completed' : 'Enrolled'}</span>
                              {course.level && <span className="tag">{course.level}</span>}
                              {course.category && <span className="tag">{course.category}</span>}
                            </div>
                            <p>{course.description}</p>
                            <small>{courseDone} of {courseLessons.length} lessons completed · {course.duration} days · {course.modules.length} modules · {course.languages || 'English, Telugu'}</small>
                            {course.enrollment && <small>Starts {formatDate(course.enrollment.startAt)} · {course.enrollment.facultyName ?? 'Faculty unassigned'}</small>}
                            <Meter value={coursePct} />
                            <div className="actions">
                              <Link className="button secondary" to={'/app/courses/' + course.id}>Open course</Link>
                            </div>
                          </div>
                        </div>
                      </article>
                    );
                  })}
                </div>

                <div className="metrics">
                  <article className="card metric"><BookOpen /><strong>{complete.length} / {lessons.length}</strong><span>Lessons completed</span></article>
                  <article className="card metric"><Bookmark /><strong>{lessons.filter(lesson => lesson.bookmarks?.length).length}</strong><span>Lessons bookmarked</span></article>
                  <article className="card metric"><ClipboardCheck /><strong>{lessons.length - complete.length}</strong><span>Lessons remaining</span></article>
                </div>

                <h2>Your course roadmap</h2>
                <div className="stack">
                  {courses.flatMap(course => course.modules.map(module => {
                    const total = module.lessons.length;
                    const done = module.lessons.filter(lesson => lesson.progress?.length).length;
                    return (
                      <article className="card weekly" key={module.id}>
                        <div>
                          <strong>Week {module.position} · {module.title}</strong>
                          <span>{done} of {total}</span>
                        </div>
                        <Meter value={total ? 100 * done / total : 0} />
                        <ReleaseBadge access={module.access} />
                        <div className="roadmap-days spaced">
                          {module.lessons.map(lesson => {
                            const isDone = Boolean(lesson.progress?.length);
                            const isLocked = Boolean(lesson.access?.locked);
                            if (isLocked) {
                              return (
                                <span key={lesson.id} className="day-pill locked" title={lesson.access ? unlockText(lesson.access) : 'Locked'}>
                                  <Lock size={12} /> D{lesson.day}
                                </span>
                              );
                            }
                            return (
                              <Link
                                key={lesson.id}
                                to={'/app/lessons/' + lesson.id}
                                className={'day-pill ' + (isDone ? 'done' : 'open')}
                                title={'Day ' + lesson.day + ' · ' + lesson.title}
                              >
                                {isDone ? <Check size={12} /> : <Play size={11} />} D{lesson.day}
                              </Link>
                            );
                          })}
                        </div>
                      </article>
                    );
                  }))}
                </div>
              </>
            )}
            <AvailableCoursesSection />
          </>
        }
      />
      <Route path="courses" element={<StudentCoursesPage courses={courses} />} />
      <Route path="courses/:courseId" element={<StudentCourseDetailPage courses={courses} />} />
      <Route path="lessons" element={<><Heading title="Daily lessons" description="Browse the full curriculum and open any unlocked lesson in your course." /><LessonList courses={courses} /></>} />
      <Route path="assignments" element={<StudentAssignments />} />
      <Route path="quizzes" element={<StudentQuizzes />} />
      <Route path="assessments" element={<StudentQuizzes />} />
      <Route path="tutor" element={<StudentTutorPage courses={courses} language={language} setLanguage={val => { localStorage.setItem('one-language', val); setLanguage(val); }} />} />
      <Route path="doubts" element={<><Heading title="Faculty support & discussions" description="Ask instructors questions about any lesson and track replies." /><FacultyDoubtsPage courses={courses} user={user} /></>} />
      <Route
        path="history"
        element={
          <>
            <Heading title="Learning history & personal notes" />
            <h2>Completed lessons</h2>
            {complete.length ? (
              <div className="card list">
                {[...complete]
                  .sort((a, b) => (b.progress?.[0].completedAt ?? '').localeCompare(a.progress?.[0].completedAt ?? ''))
                  .map(lesson => (
                    <Link className="list-row" key={lesson.id} to={'/app/lessons/' + lesson.id}>
                      <strong>{lesson.title}</strong>
                      <span>{formatDate(lesson.progress?.[0].completedAt)}</span>
                    </Link>
                  ))}
              </div>
            ) : <Empty>Completed lessons will appear here.</Empty>}

            <h2 className="spaced">Recent activity</h2>
            <Data query={historyQuery}>
              {items => items.length ? (
                <div className="card list">
                  {items.map(item => (
                    <Link className="list-row" key={item.lessonId} to={'/app/lessons/' + item.lessonId + (item.lastSection ? '?section=' + encodeURIComponent(item.lastSection) : '')}>
                      <div>
                        <strong>Day {item.lesson.day} · {item.lesson.title}</strong>
                        <small>Week {item.lesson.module.position} · {item.lesson.module.title}</small>
                      </div>
                      <span>{formatDate(item.visitedAt)}</span>
                    </Link>
                  ))}
                </div>
              ) : <Empty>Your recently opened lessons appear here.</Empty>}
            </Data>

            <h2 className="spaced">Bookmarked lessons</h2>
            {lessons.some(lesson => lesson.bookmarks?.length) ? (
              <div className="card list">
                {lessons.filter(lesson => lesson.bookmarks?.length).map(lesson => (
                  <Link className="list-row" key={lesson.id} to={'/app/lessons/' + lesson.id}>
                    <strong>{lesson.title}</strong>
                    <Bookmark size={17} />
                  </Link>
                ))}
              </div>
            ) : <Empty>You have no bookmarks yet.</Empty>}

            <h2 className="spaced">Personal study notes</h2>
            <Data query={notesQuery}>
              {items => items.length ? (
                <div className="stack">
                  {items.map(item => (
                    <article className="card" key={item.lessonId}>
                      <div className="list-row">
                        <Link to={'/app/lessons/' + item.lessonId}><strong>Day {item.lesson.day} · {item.lesson.title}</strong></Link>
                        <small>{formatDate(item.visitedAt)}</small>
                      </div>
                      <p>{item.note}</p>
                    </article>
                  ))}
                </div>
              ) : <Empty>Save personal notes inside any lesson to review them here.</Empty>}
            </Data>
          </>
        }
      />
      <Route path="attendance" element={<StudentAttendance />} />
      <Route path="certificates" element={<StudentCertificates courses={courses} />} />
      <Route path="students" element={<AccessDenied role={user.roleName} required="Admin or Faculty" nextPath={nextPath} />} />
      <Route path="users" element={<AccessDenied role={user.roleName} required="Admin" nextPath={nextPath} />} />
      <Route path="settings" element={<AccessDenied role={user.roleName} required="Admin" nextPath={nextPath} />} />
      <Route path="studio/*" element={<AccessDenied role={user.roleName} required="Admin or Faculty" nextPath={nextPath} />} />
      <Route path="*" element={<PageNotFound homeTo="/app" homeLabel="Return to overview" />} />
    </Routes>
  );
}

function AvailableCoursesSection() {
  const available = useData<AvailableCourse[]>('/learning/available-courses', true, 30000);
  const cache = useQueryClient();
  const [enrolling, setEnrolling] = useState('');
  const [enrollmentError, setEnrollmentError] = useState('');
  const [enrollmentMsg, setEnrollmentMsg] = useState('');
  return (
    <section className="stack spaced" aria-label="Available courses">
      <h2>Available courses</h2>
      <Status error={enrollmentError} message={enrollmentMsg} />
      <Data query={available}>
        {items => items.length ? (
          <div className="student-course-grid">
            {items.map(course => {
              const moduleCount = course.modules?.length ?? 0;
              const lessonCount = course.modules?.reduce((sum, m) => sum + (m.lessons?.length ?? 0), 0) ?? 0;
              return (
                <article className="card stack" key={course.id}>
                  <CourseThumbnail course={course} className="available-course-cover" />
                  <div className="stack" style={{ flex: 1 }}>
                    <div className="actions">
                      <h3>{course.title}</h3>
                      {course.level && <span className="tag">{course.level}</span>}
                      {course.category && <span className="tag">{course.category}</span>}
                    </div>
                    <p>{course.description}</p>
                    <small>{course.duration} days · {moduleCount} modules · {lessonCount} lessons · {course.languages || 'English, Telugu'}</small>
                    <div className="actions spaced">
                      <Link className="button secondary" to={'/courses/' + encodeURIComponent(course.slug)}>Explore course</Link>
                      {course.enrollmentOpen ? (
                        <button
                          type="button"
                          className="button primary"
                          disabled={Boolean(enrolling)}
                          onClick={async () => {
                            setEnrolling(course.id);
                            setEnrollmentError('');
                            setEnrollmentMsg('');
                            try {
                              await send('/learning/courses/' + course.id + '/enroll', 'POST');
                              setEnrollmentMsg('Enrolled in ' + course.title + '.');
                              await invalidateCourseQueries(cache, course.id);
                            } catch (err) {
                              setEnrollmentError((err as Error).message);
                            } finally {
                              setEnrolling('');
                            }
                          }}
                        >
                          {enrolling === course.id ? 'Enrolling…' : 'Enroll now'}
                        </button>
                      ) : (
                        <span className="tag"><Lock size={12} /> Enrollment closed · Locked</span>
                      )}
                    </div>
                  </div>
                </article>
              );
            })}
          </div>
        ) : (
          <Empty>No additional published courses available right now.</Empty>
        )}
      </Data>
    </section>
  );
}

function pendingCourseMessage(pending: number) {
  return pending === 1
    ? 'One assigned course is waiting for publication.'
    : pending + ' assigned courses are waiting for publication.';
}

function StudentCoursesPage({ courses }: { courses: Course[] }) {
  const enrollmentStatus = useData<{ pending: number; locked?: number }>('/learning/enrollment-status', true, 60_000);
  return (
    <>
      <Heading title="My courses" description="Open your enrolled courses, weekly roadmap, and study resources." />
      {courses.length ? (
        <div className="stack">
          {courses.map(course => {
            const lessons = flatten([course]);
            const done = lessons.filter(l => l.progress?.length).length;
            const pct = lessons.length ? Math.round(100 * done / lessons.length) : 0;
            const completed = lessons.length > 0 && done === lessons.length;
            return (
              <article className="card stack" key={course.id}>
                <div className="course-summary-row">
                  <CourseThumbnail course={course} privatePreview={!course.publicVisible || !course.published} className="student-course-cover" />
                  <div className="course-summary-body">
                    <div className="actions">
                      <h2>{course.title}</h2>
                      <span className="tag">{completed ? 'Completed' : 'In progress'}</span>
                      {course.level && <span className="tag">{course.level}</span>}
                      {course.category && <span className="tag">{course.category}</span>}
                    </div>
                    <p>{course.description}</p>
                    <small>{done} of {lessons.length} lessons completed · {course.duration} days · {course.modules.length} weeks · {course.languages || 'English, Telugu'}</small>
                    <Meter value={pct} />
                    <div className="actions">
                      <Link className="button primary" to={'/app/courses/' + course.id}>{completed ? 'Completed' : 'Continue learning'}</Link>
                    </div>
                  </div>
                </div>
              </article>
            );
          })}
        </div>
      ) : null}
      <Data query={enrollmentStatus}>{({ pending, locked }) => pending || locked
        ? <Empty>{pending > 0 && <p>{pendingCourseMessage(pending)} You can start learning after publication.</p>}
          {Boolean(locked) && <p>Finish the prerequisite course PDFs to open the next assigned course.</p>}</Empty>
        : courses.length === 0 ? <Empty>You are not enrolled in any course yet. Browse available courses below or contact the training center.</Empty> : null}
      </Data>
      <AvailableCoursesSection />
    </>
  );
}

function StudentCourseDetailPage({ courses }: { courses: Course[] }) {
  const { courseId } = useParams();
  const course = courses.find(c => c.id === courseId);
  const resourcesQuery = useData<CourseResourceItem[]>('/studio/courses/' + encodeURIComponent(course?.id ?? '') + '/resources', Boolean(course));
  if (!course) {
    return <PageNotFound title="Course not found" message="This course is unavailable or not in your active enrollments." homeTo="/app/courses" homeLabel="Back to my courses" />;
  }
  const lessons = flatten([course]);
  const done = lessons.filter(l => l.progress?.length).length;
  return (
    <div className="stack">
      <Heading title={course.title} description={course.description}>
        <Link className="button secondary" to="/app/courses">← My courses</Link>
      </Heading>
      <CourseThumbnail course={course} privatePreview={!course.publicVisible || !course.published} className="student-course-detail-cover" />
      <div className="card">
        <div className="list-row">
          <div>
            <strong>{done} of {lessons.length} lessons completed</strong>
            {course.objectives && <p>{course.objectives}</p>}
          </div>
          {course.enrollment && <small>Started {formatDate(course.enrollment.startAt)} · {course.enrollment.facultyName ?? 'Faculty unassigned'}</small>}
        </div>
        <Meter value={lessons.length ? 100 * done / lessons.length : 0} />
      </div>
      <LessonList courses={[course]} />
      <Status error={resourcesQuery.error?.message} />
      {resourcesQuery.data && resourcesQuery.data.length > 0 && (
        <details className="card expandable" open>
          <summary>Course reference resources ({resourcesQuery.data.length})</summary>
          <CourseResourceList items={resourcesQuery.data} trackCompletion />
        </details>
      )}
    </div>
  );
}

function StudentTutorPage({
  courses,
  language,
  setLanguage,
}: {
  courses: Course[];
  language: LessonLanguage;
  setLanguage: (lang: LessonLanguage) => void;
}) {
  return (
    <>
      <Heading title="AI Tutor" description="Ask course-grounded questions in English or Telugu across your published lessons." />
      <AiTutorPanel courses={courses} language={language} onLanguageChange={setLanguage} />
    </>
  );
}

function LessonList({ courses }: { courses: Course[] }) {
  if (!courses.length) {
    return (
      <Empty>
        You are not enrolled in any course yet. Contact the training center or <Link to="/curriculum">view published courses</Link>.
      </Empty>
    );
  }
  return (
    <div className="stack">
      {courses.flatMap(course => course.modules.map(module => (
        <article className="card list" key={module.id}>
          <h2>Week {module.position} · {module.title}</h2>
          <ReleaseBadge access={module.access} />
          {module.lessons.map(lesson => {
            const label = (
              <div>
                <small>Day {lesson.day}</small>
                <strong>{lesson.title}</strong>
                {lesson.access?.locked && <small>{unlockText(lesson.access)}</small>}
              </div>
            );
            return lesson.access?.locked ? (
              <div className="list-row muted" key={lesson.id}>{label}<Lock size={18} aria-label="Locked" /></div>
            ) : (
              <Link className="list-row" key={lesson.id} to={'/app/lessons/' + lesson.id}>
                {label}
                {lesson.progress?.length ? <Check size={18} /> : <BookOpen size={18} />}
              </Link>
            );
          })}
        </article>
      )))}
    </div>
  );
}

function ReleaseBadge({ access }: { access?: AccessState }) {
  if (!access) return null;
  return <p className="release-badge"><span className="tag">{access.locked ? 'Locked' : 'Available'}</span>{access.locked && <small>{unlockText(access)}</small>}</p>;
}

function UpcomingActivities() {
  const assignments = useData<Assignment[]>('/learning/assignments', true, 60000);
  const quizzes = useData<Quiz[]>('/learning/quizzes', true, 60000);
  const activities = [
    ...(assignments.data ?? []).filter(item => !item.access?.locked && !item.submissions?.length && (!item.dueAt || Date.parse(item.dueAt) >= Date.now())).map(item => ({ id: item.id, title: item.title, day: item.lesson?.day ?? 0, path: '/app/assignments' })),
    ...(quizzes.data ?? []).filter(item => !item.archivedVersion && !item.access?.locked && !item.attempts.some(attempt => attempt.passed) && item.attempts.filter(attempt => attempt.submittedAt).length < item.maxAttempts).map(item => ({ id: item.id, title: item.title, day: item.lesson?.day ?? 0, path: '/app/quizzes' })),
  ].sort((a, b) => a.day - b.day).slice(0, 4);
  return <section className="spaced"><h2>Upcoming activities</h2>{assignments.isPending || quizzes.isPending ? <div className="skeleton" aria-label="Loading" /> :
    <><Status error={assignments.error?.message ?? quizzes.error?.message} />{activities.length ? <div className="card list">{activities.map(item => <Link to={item.path} className="list-row" key={item.id}><strong>{item.title}</strong><span>Day {item.day}</span></Link>)}</div> : <Empty>No activities are currently available.</Empty>}</>}</section>;
}

export function LessonPage({ courses, user }: { courses: Course[]; user: User }) {
  const { id } = useParams();
  const query = useData<Lesson>('/learning/lessons/' + id);
  return <Data query={query}>{lesson => lesson.dayLearning
    ? <DayLearningPage key={lesson.id} lesson={lesson} courses={courses} />
    : <LessonView key={lesson.id} lesson={lesson} courses={courses} student={user.roleName === 'STUDENT'} />}</Data>;
}

const tabs = ['Theory', 'Practice', 'Prompts', 'Assignments', 'Quiz', 'Resources'];
function QuestionDifficulty({ level }: { level?: string }) {
  const labels: Record<string, string> = { FOUNDATION: 'Foundation', INTERMEDIATE: 'Intermediate', APPLICATION: 'Application', ADVANCED: 'Advanced', SYNTHESIS: 'Synthesis' };
  return level && labels[level] ? <small className="tag">{labels[level]}</small> : null;
}

function LessonView({ lesson, courses, student }: { lesson: Lesson; courses: Course[]; student: boolean }) {
  const location = useLocation();
  const initialSectionParam = new URLSearchParams(location.search).get('section') ?? '';
  const [language, setLanguage] = useState<LessonLanguage>(() => localStorage.getItem('one-language') === 'te' ? 'te' : 'en');
  const [projector, setProjector] = useState(false);
  const [tutorOpen, setTutorOpen] = useState(false);
  const [notesOpen, setNotesOpen] = useState(false);
  const [facultyOpen, setFacultyOpen] = useState(false);

  const course = courses.find(c => c.modules.some(m => m.lessons.some(l => l.id === lesson.id)));
  const mod = course?.modules.find(m => m.lessons.some(l => l.id === lesson.id));

  const lessonCtx: LessonContext | undefined = course && mod
    ? {
        courseId: course.id,
        courseTitle: course.title,
        weekId: mod.id,
        weekNumber: mod.position,
        dayNumber: lesson.day,
        lessonId: lesson.id,
        lessonTitle: lesson.title,
      }
    : undefined;

  if (lesson.managed && student) {
    return (
      <ManagedLessonView
        lesson={lesson}
        courses={courses}
        lessonCtx={lessonCtx}
        initialSectionId={initialSectionParam || lesson.workspace?.lastSection || ''}
        language={language}
        setLanguage={val => {
          localStorage.setItem('one-language', val);
          setLanguage(val);
        }}
        projector={projector}
        setProjector={setProjector}
        tutorOpen={tutorOpen}
        setTutorOpen={setTutorOpen}
        notesOpen={notesOpen}
        setNotesOpen={setNotesOpen}
        facultyOpen={facultyOpen}
        setFacultyOpen={setFacultyOpen}
      />
    );
  }

  return (
    <LegacyLessonView
      lesson={lesson}
      courses={courses}
      student={student}
      lessonCtx={lessonCtx}
      language={language}
      setLanguage={val => {
        localStorage.setItem('one-language', val);
        setLanguage(val);
      }}
      projector={projector}
      setProjector={setProjector}
      tutorOpen={tutorOpen}
      setTutorOpen={setTutorOpen}
      notesOpen={notesOpen}
      setNotesOpen={setNotesOpen}
      facultyOpen={facultyOpen}
      setFacultyOpen={setFacultyOpen}
    />
  );
}

function ReadingConfirmation({ lesson, section, complete }: { lesson: Lesson; section?: PathStep; complete: boolean }) {
  const cache = useQueryClient();
  const dialog = useRef<HTMLDialogElement>(null);
  const title = useId();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [message, setMessage] = useState('');

  async function confirmReading() {
    setBusy(true);
    setError('');
    try {
      const result = await send<{ completedAt: string | null; remaining?: string }>(
        '/learning/lessons/' + lesson.id + '/reading/confirm', 'POST', { sectionId: section?.id, confirmed: true },
      );
      dialog.current?.close();
      setMessage(result.completedAt ? 'Reading confirmed. Lesson completed.' : `Reading confirmed. Continue with ${result.remaining}.`);
      await cache.invalidateQueries();
    } catch (failure) {
      setError((failure as Error).message);
    } finally {
      setBusy(false);
    }
  }

  return <div className="stack spaced">
    {!complete && <div className="actions"><button type="button" className="button primary" disabled={busy} onClick={() => { setError(''); dialog.current?.showModal(); }}>
      <Check size={16} /> Mark as Read &amp; Finish Lesson
    </button></div>}
    <Status message={message} />
    <dialog className="card reading-dialog" ref={dialog} aria-labelledby={title} onCancel={event => { if (busy) event.preventDefault(); }}>
      <h2 id={title}>Confirm your reading</h2>
      <p>Confirm that you finished reading the material. The next lesson opens when all required activities are complete.</p>
      <Status error={error} />
      <div className="actions">
        <button type="button" className="button secondary" disabled={busy} autoFocus onClick={() => dialog.current?.close()}>Keep reading</button>
        <button type="button" className="button primary" disabled={busy} onClick={() => void confirmReading()}>{busy ? 'Saving…' : 'Confirm reading'}</button>
      </div>
    </dialog>
  </div>;
}

function LessonCompletion({ lesson, course }: { lesson: Lesson; course?: Course }) {
  if (!lesson.progress) return null;
  const lessons = course?.modules.flatMap(module => module.lessons) ?? [];
  const total = lessons.length;
  const completed = lessons.filter(item => item.id === lesson.id || item.progress?.length).length;
  const percent = total ? Math.round(100 * completed / total) : 0;
  return <section className="card lesson-completion spaced" aria-label="Lesson completion">
    <strong><Check size={16} /> Lesson completed</strong>
    <p><time dateTime={lesson.progress.completedAt}>{new Date(lesson.progress.completedAt).toLocaleString()}</time></p>
    {total > 0 && <><p>Course progress · {percent}% · {completed} of {total} lessons</p><Meter value={percent} /></>}
  </section>;
}

function ManagedLessonView({
  lesson,
  courses,
  lessonCtx,
  initialSectionId,
  language,
  setLanguage,
  projector,
  setProjector,
  tutorOpen,
  setTutorOpen,
  notesOpen,
  setNotesOpen,
  facultyOpen,
  setFacultyOpen,
}: {
  lesson: Lesson;
  courses: Course[];
  lessonCtx?: LessonContext;
  initialSectionId: string;
  language: LessonLanguage;
  setLanguage: (l: LessonLanguage) => void;
  projector: boolean;
  setProjector: (v: boolean) => void;
  tutorOpen: boolean;
  setTutorOpen: (v: boolean | ((p: boolean) => boolean)) => void;
  notesOpen: boolean;
  setNotesOpen: (v: boolean | ((p: boolean) => boolean)) => void;
  facultyOpen: boolean;
  setFacultyOpen: (v: boolean | ((p: boolean) => boolean)) => void;
}) {
  const navigate = useNavigate();
  const [searchParams, setSearchParams] = useSearchParams();
  const cache = useQueryClient();
  const action = useAction();
  const pathQuery = useData<LessonPathState>('/studio/lessons/' + lesson.id + '/path');
  const path = pathQuery.data ?? lesson.path;
  const steps = path?.steps ?? lesson.sections ?? [];
  const [selectedId, setSelectedId] = useState(() => searchParams.get('section') || initialSectionId);
  const [note, setNote] = useState(path?.workspace?.note ?? lesson.workspace?.note ?? '');
  const [noteMsg, setNoteMsg] = useState('');

  useEffect(() => {
    const paramSec = searchParams.get('section');
    if (paramSec && paramSec !== selectedId) setSelectedId(paramSec);
  }, [searchParams]);

  useEffect(() => {
    if (path?.workspace?.note !== undefined && !note) setNote(path.workspace.note);
  }, [path?.workspace?.note]);

  const activeStep: PathStep | undefined =
    steps.find(s => s.id === selectedId && !s.locked)
    ?? steps.find(s => !s.complete && !s.locked)
    ?? steps.find(s => !s.locked)
    ?? steps[0];

  const course = courses.find(c => c.modules.some(m => m.lessons.some(l => l.id === lesson.id)));
  const all = course ? flatten([course]) : [];
  const index = all.findIndex(item => item.id === lesson.id);
  const previous = all[index - 1];
  const next = all[index + 1];

  const courseResourcesQuery = useData<CourseResourceItem[]>(
    '/studio/courses/' + encodeURIComponent(course?.id ?? '') + '/resources',
    Boolean(course?.id),
  );
  const lessonJobQuery = useData<StudentAssessmentStatus>(
    '/learning/assessment-status?lessonId=' + encodeURIComponent(lesson.id),
    lesson.quizzes.length === 0,
    query => (query.state.data?.pendingCount ? 2500 : false),
  );
  const prevLessonPending = useRef(0);
  const lessonPendingCount = lessonJobQuery.data?.pendingCount ?? 0;
  useEffect(() => {
    if (prevLessonPending.current > 0 && lessonPendingCount === 0) {
      void cache.invalidateQueries({ queryKey: ['/learning/lessons/' + lesson.id] });
      void cache.invalidateQueries({ queryKey: ['/learning/quizzes'] });
    }
    prevLessonPending.current = lessonPendingCount;
  }, [lessonPendingCount, lesson.id, cache]);
  const liveJobStatus = lessonJobQuery.data?.jobs?.[0] ?? lesson.assessmentJobStatus;

  const selectStep = (step: PathStep) => {
    if (step.locked) return;
    setSelectedId(step.id);
    const nextParams = new URLSearchParams(searchParams);
    nextParams.set('section', step.id);
    setSearchParams(nextParams, { replace: true });
    void send('/studio/lessons/' + lesson.id + '/workspace', 'PUT', { section: step.id }).catch(() => {});
  };

  const completeStep = async (step: PathStep) => {
    await send('/studio/lessons/' + lesson.id + '/workspace', 'PUT', { section: step.id, complete: true });
    await cache.invalidateQueries();
    const nextUnlocked = steps.find((s, i) => i > steps.findIndex(item => item.id === step.id));
    if (nextUnlocked) {
      setSelectedId(nextUnlocked.id);
      const nextParams = new URLSearchParams(searchParams);
      nextParams.set('section', nextUnlocked.id);
      setSearchParams(nextParams, { replace: true });
    }
  };

  const saveNote = async () => {
    setNoteMsg('');
    await send('/studio/lessons/' + lesson.id + '/workspace', 'PUT', { note, section: activeStep?.id });
    setNoteMsg('Personal note saved.');
    void cache.invalidateQueries({ queryKey: ['/studio/notes'] });
  };

  const bodyText = activeStep
    ? (language === 'te' ? (activeStep.te || activeStep.en) : (activeStep.en || activeStep.te))
    : '';
  const activeCat = activeStep ? sectionCategory(activeStep.kind) : '';
  const readingStep = activeStep && isReadingSection(activeStep.kind, activeStep.files.some(file => isReadingFile(file.mime ?? '')));

  const present = () => {
    setProjector(true);
    if (document.documentElement.requestFullscreen) void document.documentElement.requestFullscreen().catch(() => {});
  };
  const close = () => {
    setProjector(false);
    if (document.fullscreenElement) void document.exitFullscreen().catch(() => {});
  };

  return (
    <article className={'lesson ' + (projector ? 'projector' : '')}>
      <Heading title={lesson.title} description={'Day ' + lesson.day + ' · Lesson ' + (index + 1) + ' of ' + all.length}>
        <div className="actions">
          {!projector && (
            <button type="button" className="button secondary" onClick={() => setTutorOpen(v => !v)}>
              <Bot size={16} /> {tutorOpen ? 'Hide AI Tutor' : 'AI Tutor'}
            </button>
          )}
          {projector ? (
            <button type="button" className="button secondary" onClick={close}><Minimize size={17} /> Exit projector mode</button>
          ) : (
            <button type="button" className="button secondary" onClick={present}><Maximize size={17} /> Projector mode</button>
          )}
        </div>
      </Heading>

      <div className="card lesson-toolbar">
        <div className="segmented" aria-label="Theory language">
          <button type="button" aria-pressed={language === 'en'} onClick={() => setLanguage('en')}>English</button>
          <button type="button" aria-pressed={language === 'te'} onClick={() => setLanguage('te')}>తెలుగు</button>
        </div>
        <div className="actions">
          <button type="button" className="button secondary" onClick={() => setNotesOpen(v => !v)}>
            <NotebookPen size={16} /> Personal notes
          </button>
          <button type="button" className="button secondary" onClick={() => setFacultyOpen(v => !v)}>
            <HelpCircle size={16} /> Ask faculty
          </button>
          <button
            type="button"
            className="button secondary"
            aria-pressed={!!lesson.bookmark}
            onClick={() => action.run({ path: '/learning/lessons/' + lesson.id + '/bookmark', method: 'PUT', data: { saved: !lesson.bookmark } })}
          >
            <Bookmark size={16} /> {lesson.bookmark ? 'Bookmarked' : 'Bookmark'}
          </button>
        </div>
      </div>

      {path && (
        <div className="card path-progress-banner">
          <div className="list-row">
            <div>
              <strong>Lesson Progress: {path.overallProgress ?? 0}%</strong>
              <small>
                {path.waiting
                  ? (path.waitingReason || `Complete "${path.waiting}" to unlock the next requirement.`)
                  : 'All mandatory activities completed.'}
              </small>
            </div>
            {path.remainingRequirements && path.remainingRequirements.length > 0 && (
              <span className="tag">{path.remainingRequirements.length} mandatory remaining</span>
            )}
          </div>
          <Meter value={path.overallProgress ?? 0} />
        </div>
      )}

      <div className={'lesson-workspace ' + (tutorOpen && !projector ? 'with-tutor' : '')}>
        {!projector && (
          <aside className="card stepper-aside" aria-label="Lesson learning path">
            <h3>Lesson Path</h3>
            <div className="stack">
              {steps.map((step, idx) => {
                const stateClass = step.complete ? 'done' : step.locked ? 'locked' : activeStep?.id === step.id ? 'current' : 'open';
                return (
                  <button
                    key={step.id}
                    type="button"
                    disabled={step.locked}
                    onClick={() => selectStep(step)}
                    className={'step-row ' + stateClass}
                  >
                    <span className="step-icon">
                      {step.complete ? <Check size={14} /> : step.locked ? <Lock size={14} /> : <Play size={12} />}
                    </span>
                    <div className="step-info">
                      <strong>{idx + 1}. {sectionDisplayTitle(step, language)}</strong>
                      <small>
                        {step.locked
                          ? step.reason
                          : step.complete
                            ? 'Completed'
                            : step.statusDetail || (step.required ? 'Mandatory' : 'Optional')}
                      </small>
                    </div>
                  </button>
                );
              })}
            </div>
          </aside>
        )}

        <div className="stack">
          {activeStep ? (
            <div className="card prose lesson-body">
              <div className="list-row">
                <div>
                  <h2>{sectionDisplayTitle(activeStep, language)}</h2>
                  <small>{activeStep.kind} · {activeStep.required ? 'Mandatory activity' : 'Optional enrichment'}</small>
                </div>
                {activeStep.complete && <span className="tag">Completed</span>}
              </div>

              {activeStep.locked ? (
                <div className="empty spaced">
                  <Lock size={24} />
                  <strong>This activity is locked</strong>
                  <p>{activeStep.reason}</p>
                </div>
              ) : (
                <>
                  {activeCat === 'video' && (
                    <VideoLecturePlayer
                      lessonId={lesson.id}
                      sectionId={activeStep.id}
                      title={sectionDisplayTitle(activeStep, language)}
                      description={bodyText}
                      url={activeStep.url}
                      files={activeStep.files}
                      durationHint={activeStep.duration}
                      complete={activeStep.complete}
                      videoProgress={activeStep.videoProgress}
                      student
                      onConfirmed={() => void cache.invalidateQueries()}
                    />
                  )}

                  {activeCat !== 'video' && bodyText && <RichRenderer content={bodyText} language={language} />}

                  {activeStep.files.length > 0 && (
                    <div className="spaced">
                      <PdfResourceDeck files={activeStep.files} lessonId={readingStep ? lesson.id : undefined} />
                    </div>
                  )}

                  {activeCat === 'assignment' && (
                    <div className="spaced">
                      {lesson.assignments.length ? (
                        lesson.assignments.map(a => <AssignmentForm key={a.id} assignment={a} language={language} />)
                      ) : (
                        <Empty>No assignment configured for this section yet.</Empty>
                      )}
                    </div>
                  )}

                  {activeCat === 'quiz' && (
                    <div className="spaced">
                      {lesson.quizzes.length ? (
                        lesson.quizzes.map(q => <StudentAssessmentCard key={q.id} quiz={q} ReleaseBadge={ReleaseBadge} />)
                      ) : (
                        <Empty>No quiz configured for this section yet.</Empty>
                      )}
                    </div>
                  )}

                  {readingStep && <ReadingConfirmation key={activeStep.id} lesson={lesson} section={activeStep} complete={activeStep.complete} />}

                  {!readingStep && !['video', 'quiz', 'assignment'].includes(activeCat) && !activeStep.complete && (
                    <div className="actions spaced">
                      <button type="button" className="button primary" onClick={() => void completeStep(activeStep)}>
                        <Check size={16} /> Mark section completed & continue
                      </button>
                    </div>
                  )}
                </>
              )}
            </div>
          ) : (
            <Empty>No sections published for this lesson yet.</Empty>
          )}

          <Status error={courseResourcesQuery.error?.message} />
          {activeCat !== 'quiz' && lesson.quizzes.length > 0 && (
            <details className="card expandable spaced" open={Boolean(lesson.progress)}>
              <summary><ClipboardCheck size={16} /> Lesson assessments ({lesson.quizzes.length})</summary>
              <div className="stack spaced">
                {lesson.quizzes.map(q => <StudentAssessmentCard key={q.id} quiz={q} ReleaseBadge={ReleaseBadge} />)}
              </div>
            </details>
          )}
          {lesson.quizzes.length === 0 && liveJobStatus && liveJobStatus.status !== 'FAILED' && (
            <div className="card stack spaced">
              <strong>
                {liveJobStatus.status === 'AWAITING_TRANSCRIPT'
                  ? 'Assessment awaiting video transcript'
                  : 'AI is preparing this lesson assessment…'}
              </strong>
              <small>
                {liveJobStatus.status === 'AWAITING_TRANSCRIPT'
                  ? 'Captions or transcript notes are not available yet for this video.'
                  : `Processing "${liveJobStatus.sourceName}" (${liveJobStatus.progress}%). Once finished, your assessment will appear here and in Assessments.`}
              </small>
            </div>
          )}
          {courseResourcesQuery.data && courseResourcesQuery.data.length > 0 && (
            <details className="card expandable">
              <summary>Course reference resources ({courseResourcesQuery.data.length})</summary>
              <CourseResourceList items={courseResourcesQuery.data} />
            </details>
          )}

          {notesOpen && (
            <section className="card form">
              <h3><NotebookPen size={17} /> Personal lesson notes</h3>
              <textarea rows={4} value={note} onChange={e => setNote(e.target.value)} placeholder="Write personal study notes for this lesson…" />
              <div className="actions">
                <button type="button" className="button primary" onClick={() => void saveNote()}>Save note</button>
                <Status message={noteMsg} />
              </div>
            </section>
          )}

          {facultyOpen && <AskFacultyLessonSection lessonId={lesson.id} sectionKey={activeStep?.id} />}
        </div>

        {tutorOpen && !projector && (
          <AiTutorPanel
            courses={courses}
            currentLesson={lessonCtx ? { ...lessonCtx, currentSection: activeStep?.title } : undefined}
            language={language}
            onLanguageChange={setLanguage}
            onClose={() => setTutorOpen(false)}
          />
        )}
      </div>

      {!projector && (
        <>
          <Feedback action={action} />
          <LessonCompletion lesson={lesson} course={course} />
          <div className="lesson-navigation">
            <button disabled={!previous || previous.access?.locked} className="button secondary" onClick={() => navigate('/app/lessons/' + previous.id)}>Previous lesson</button>
            <button
              className="button primary"
              disabled={!!lesson.progress || !!path?.waiting || action.pending}
              onClick={() => action.run({ path: '/learning/lessons/' + lesson.id + '/progress', method: 'PUT' })}
            >
              <Check size={17} /> {lesson.progress ? 'Completed' : 'Mark as completed'}
            </button>
            <button disabled={!next || next.access?.locked} className="button secondary" onClick={() => navigate('/app/lessons/' + next.id)}>Next lesson</button>
          </div>
          {next?.access?.locked && <ReleaseBadge access={next.access} />}
        </>
      )}
    </article>
  );
}

function LegacyLessonView({
  lesson,
  courses,
  student,
  lessonCtx,
  language,
  setLanguage,
  projector,
  setProjector,
  tutorOpen,
  setTutorOpen,
  notesOpen,
  setNotesOpen,
  facultyOpen,
  setFacultyOpen,
}: {
  lesson: Lesson;
  courses: Course[];
  student: boolean;
  lessonCtx?: LessonContext;
  language: LessonLanguage;
  setLanguage: (l: LessonLanguage) => void;
  projector: boolean;
  setProjector: (v: boolean) => void;
  tutorOpen: boolean;
  setTutorOpen: (v: boolean | ((p: boolean) => boolean)) => void;
  notesOpen: boolean;
  setNotesOpen: (v: boolean | ((p: boolean) => boolean)) => void;
  facultyOpen: boolean;
  setFacultyOpen: (v: boolean | ((p: boolean) => boolean)) => void;
}) {
  const [searchParams, setSearchParams] = useSearchParams();
  const urlTab = searchParams.get('tab');
  const tab = urlTab && tabs.includes(urlTab) ? urlTab : 'Theory';
  const setTab = (nextTab: string | ((cur: string) => string)) => {
    const resolved = typeof nextTab === 'function' ? nextTab(tab) : nextTab;
    const nextParams = new URLSearchParams(searchParams);
    nextParams.set('tab', resolved);
    setSearchParams(nextParams, { replace: true });
  };
  const [copied, setCopied] = useState('');
  const [note, setNote] = useState(lesson.workspace?.note ?? '');
  const [noteMsg, setNoteMsg] = useState('');
  const navigate = useNavigate();
  const action = useAction();
  const course = courses.find(item => item.id === lessonCtx?.courseId);
  const all = course ? flatten([course]) : [];
  const index = all.findIndex(item => item.id === lesson.id);
  const previous = all[index - 1];
  const next = all[index + 1];
  const c = lesson.content;
  const attachedFiles = (lesson.files ?? []).map(f => ({
    fileId: f.id,
    title: f.title || f.name,
    description: f.description,
    language: f.language,
    download: f.downloadable,
    visible: f.published,
    mime: f.mime,
    bytes: f.bytes,
    name: f.name,
  }));
  const hasReading = student && attachedFiles.some(file => isReadingFile(file.mime));

  const prompts = <><h3>{lessonHeading('prompts', language)}</h3>{translated(language, c.prompts ?? [], c.promptsTe).map((item, i) =>
    <div className="prompt-copy" key={i} lang={language}><pre>{item}</pre><button className="button secondary" onClick={() => void navigator.clipboard.writeText(item).then(() => setCopied('Copied to clipboard.')).catch(() => setCopied('Select the prompt text to copy it.'))}>Copy prompt</button></div>)}<p role="status">{copied}</p></>;
  const present = () => { setProjector(true); if (document.documentElement.requestFullscreen) void document.documentElement.requestFullscreen().catch(() => {}); };
  const close = () => { setProjector(false); if (document.fullscreenElement) void document.exitFullscreen(); };

  useEffect(() => {
    if (!projector) return;
    function onKey(event: KeyboardEvent) {
      if ((event.target as HTMLElement).matches('input, textarea, select')) return;
      if (event.key === 'Escape') close();
      if (event.key === 'ArrowRight' || event.key === 'ArrowLeft') {
        const offset = event.key === 'ArrowRight' ? 1 : -1;
        setTab(value => tabs[Math.max(0, Math.min(tabs.length - 1, tabs.indexOf(value) + offset))]);
      }
    }
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [projector]);
  useEffect(() => () => { if (document.fullscreenElement) void document.exitFullscreen().catch(() => {}); }, []);

  const save = () => {
    saveFile(new Blob([lessonNotes(lesson.title, c, language)], { type: 'text/markdown;charset=utf-8' }), 'one-ai-day-' + lesson.day + '-' + language + '.md');
  };

  return (
    <article className={'lesson ' + (projector ? 'projector' : '')}>
      <Heading title={lesson.title} description={'Day ' + lesson.day + ' · Lesson ' + (index + 1) + ' of ' + all.length}>
        <div className="actions">
          {student && !projector && (
            <button type="button" className="button secondary" onClick={() => setTutorOpen(v => !v)}>
              <Bot size={16} /> {tutorOpen ? 'Hide AI Tutor' : 'AI Tutor'}
            </button>
          )}
          {projector ? (
            <button className="button secondary" onClick={close}><Minimize size={17} /> Exit projector mode</button>
          ) : (
            <button className="button secondary" onClick={present}><Maximize size={17} /> Projector mode</button>
          )}
        </div>
      </Heading>
      <div className="card lesson-toolbar">
        <div className="segmented" aria-label="Theory language">
          <button aria-pressed={language === 'en'} onClick={() => setLanguage('en')}>English</button>
          <button aria-pressed={language === 'te'} onClick={() => setLanguage('te')}>తెలుగు</button>
        </div>
        <div className="actions">
          {student && !projector && (
            <>
              <button type="button" className="button secondary" onClick={() => setNotesOpen(v => !v)}><NotebookPen size={16} /> Notes</button>
              <button type="button" className="button secondary" onClick={() => setFacultyOpen(v => !v)}><HelpCircle size={16} /> Ask faculty</button>
              <button className="button secondary" aria-pressed={!!lesson.bookmark} onClick={() => action.run({ path: '/learning/lessons/' + lesson.id + '/bookmark', method: 'PUT', data: { saved: !lesson.bookmark } })}><Bookmark size={16} /> {lesson.bookmark ? 'Bookmarked' : 'Bookmark'}</button>
            </>
          )}
          <button className="button secondary" onClick={save}><Download size={16} /> Lesson notes</button>
        </div>
      </div>

      <div className="tabs" aria-label="Lesson sections">{tabs.map(item => <button aria-pressed={item === tab} key={item} onClick={() => setTab(item)}>{item}</button>)}</div>

      <div className={'lesson-workspace single-main ' + (tutorOpen && !projector ? 'with-tutor' : '')}>
        <div className="stack">
          <div className="card prose lesson-body">
            {tab === 'Theory' && <LessonTheory c={c} language={language} staff={!student} />}
            {tab === 'Practice' && <><LessonPractice c={c} language={language} />{prompts}</>}
            {tab === 'Prompts' && prompts}
            {tab === 'Assignments' && <><div lang={language}><h2>{lessonHeading('assignment', language)}</h2><p>{translated(language, c.assignment, c.assignmentTe)}</p></div>{student && lesson.assignments.map(item => <AssignmentForm key={item.id} assignment={item} language={language} />)}</>}
            {tab === 'Quiz' && <><h2>{language === 'te' ? 'ఫలితంపై ఆలోచన' : 'Review what you learned'}</h2><p lang={language}>{language === 'te' && c.practical ? c.practical.goal.te : c.check.question}</p><details className="expandable"><summary>{language === 'te' ? 'వివరణ చూడండి' : 'Show explanation'}</summary><p lang={language}>{language === 'te' && c.practical ? c.practical.interpretation.te : c.check.answer}</p></details>{student ? lesson.quizzes.map(quiz => <StudentAssessmentCard key={quiz.id} quiz={quiz} ReleaseBadge={ReleaseBadge} />) : <StaffLessonQuizzes lessonId={lesson.id} />}</>}
            {tab === 'Resources' && (
              <>
                <h2>Additional resources</h2>
                <ul>{(c.resources ?? []).map(item => <li key={item.url}><a href={item.url} target="_blank" rel="noreferrer">{item.label}</a></li>)}</ul>
                {attachedFiles.length > 0 && <div className="spaced"><PdfResourceDeck files={attachedFiles} lessonId={student ? lesson.id : undefined} /></div>}
                {hasReading && <ReadingConfirmation lesson={lesson} complete={Boolean(lesson.progress || lesson.readingConfirmed)} />}
                {lesson.readingConfirmed && !lesson.progress && <p className="muted">Reading confirmed. Complete the remaining lesson activities.</p>}
              </>
            )}
          </div>

          {student && notesOpen && (
            <section className="card form">
              <h3><NotebookPen size={17} /> Personal study notes</h3>
              <textarea rows={4} value={note} onChange={e => setNote(e.target.value)} placeholder="Save notes for this lesson…" />
              <div className="actions">
                <button
                  type="button"
                  className="button primary"
                  onClick={async () => {
                    await send('/studio/lessons/' + lesson.id + '/workspace', 'PUT', { note, section: tab });
                    setNoteMsg('Saved.');
                  }}
                >
                  Save note
                </button>
                <Status message={noteMsg} />
              </div>
            </section>
          )}

          {student && facultyOpen && <AskFacultyLessonSection lessonId={lesson.id} sectionKey={tab} />}
        </div>

        {student && tutorOpen && !projector && (
          <AiTutorPanel
            courses={courses}
            currentLesson={lessonCtx ? { ...lessonCtx, currentSection: tab } : undefined}
            language={language}
            onLanguageChange={setLanguage}
            onClose={() => setTutorOpen(false)}
          />
        )}
      </div>

      {!projector && <>
        <Feedback action={action} />
        <LessonCompletion lesson={lesson} course={course} />
        <div className="lesson-navigation">
          <button disabled={!previous || previous.access?.locked} className="button secondary" onClick={() => navigate('/app/lessons/' + previous.id)}>Previous lesson</button>
          {student && !lesson.progress && (hasReading
            ? <button className="button secondary" onClick={() => setTab('Resources')}>Open reading materials</button>
            : <button className="button primary" disabled={action.pending} onClick={() => action.run({ path: '/learning/lessons/' + lesson.id + '/progress', method: 'PUT' })}><Check size={17} /> Mark as completed</button>)}
          <button disabled={!next || next.access?.locked} className="button secondary" onClick={() => navigate('/app/lessons/' + next.id)}>Next lesson</button>
        </div>
        {next?.access?.locked && <ReleaseBadge access={next.access} />}
      </>}
    </article>
  );
}

function StaffLessonQuizzes({ lessonId }: { lessonId: string }) {
  const query = useData<{ id: string; title: string; questions: Question[] }[]>('/staff/quizzes?lessonId=' + encodeURIComponent(lessonId));
  return <Data query={query}>{items => items.length ? <div className="stack">{items.map(quiz => <details className="card expandable" key={quiz.id}>
    <summary>{quiz.title} · {quiz.questions.length} questions</summary>
    <ol>{quiz.questions.map(question => <li key={question.id}>
      <strong>{question.text}</strong> <QuestionDifficulty level={question.difficulty} />
      <ul>{question.options.map(option => <li key={option.id}>{option.text}{option.correct && <strong> · Correct</strong>}</li>)}</ul>
      <p>{question.explanation}</p>
    </li>)}</ol>
  </details>)}</div> : <Empty>No quizzes are available for this lesson.</Empty>}</Data>;
}
function StudentAssignments() {
  const query = useData<Assignment[]>('/learning/assignments', true, 60000);
  const [language, setLanguage] = useState<LessonLanguage>(() => localStorage.getItem('one-language') === 'te' ? 'te' : 'en');
  return <><Heading title="Assignments" description="Submit your work and review marks and faculty feedback."><label>Instructions language<select value={language} onChange={event => { const value = event.target.value as LessonLanguage; setLanguage(value); localStorage.setItem('one-language', value); }}><option value="en">English</option><option value="te">తెలుగు</option></select></label></Heading><Data query={query}>{items => items.length ? <div className="stack">{items.map(item => <AssignmentForm key={item.id} assignment={item} language={language} />)}</div> : <Empty>No assignments are available.</Empty>}</Data></>;
}
function AssignmentForm({ assignment, language }: { assignment: Assignment; language: LessonLanguage }) {
  const action = useAction();
  const last = assignment.submissions?.[0];
  const closed = !!assignment.dueAt && new Date(assignment.dueAt) < new Date();
  if (assignment.access?.locked) return <article className="card"><h3>{assignment.title}</h3><ReleaseBadge access={assignment.access} /></article>;
  return <details className="card expandable assignment"><summary>{assignment.title}<span className="tag">{last?.marks != null ? 'Evaluated' : last ? 'Submitted' : closed ? 'Closed' : 'Pending'}</span></summary><p lang={language}>{translated(language, assignment.instructions, assignment.instructionsTe ?? undefined)}</p><p className="muted">{assignment.dueAt ? 'Due ' + formatDate(assignment.dueAt) : 'No deadline'} · {assignment.maxMarks} points</p>{last && <div className="submission-info"><p>{last.answer || 'File submission'}</p>{last.fileName && <p>Attached {last.fileName} <button type="button" className="text-link" onClick={() => void download('/learning/submissions/' + last.id + '/file', last.fileName!)}>Download</button></p>}{last.marks != null && <><strong>Marks {last.marks} / {assignment.maxMarks}</strong><p>{last.feedback}</p></>}</div>}{last?.marks == null && !closed && <form className="form" onSubmit={event => { const data = formValues(event); if (!(data.get('attachment') as File | null)?.size) data.delete('attachment'); action.run({ path: '/learning/assignments/' + assignment.id + '/submissions', method: 'POST', data }); }}><label>Answer<textarea name="answer" rows={4} defaultValue={last?.answer} /></label><label>Attachment<input name="attachment" type="file" accept=".pdf,.png,.jpg,.jpeg,.txt,.md" /><small>PDF, PNG, JPEG, TXT, or Markdown, up to 5 MB. Reattach any file when replacing a submission.</small></label><button className="button primary" disabled={action.pending}>{last ? 'Replace submission' : 'Submit assignment'}</button></form>}<Feedback action={action} /></details>;
}
function StudentQuizzes() {
  const cache = useQueryClient();
  const statusQuery = useData<StudentAssessmentStatus>(
    '/learning/assessment-status',
    true,
    query => (query.state.data?.pendingCount ? 2500 : false),
  );
  const pendingCount = statusQuery.data?.pendingCount ?? 0;
  const awaitingCount = statusQuery.data?.awaitingTranscriptCount ?? 0;
  const prevPending = useRef(0);

  useEffect(() => {
    if (prevPending.current > 0 && pendingCount === 0) {
      void cache.invalidateQueries({ queryKey: ['/learning/quizzes'] });
    }
    prevPending.current = pendingCount;
  }, [pendingCount, cache]);

  const query = useData<Quiz[]>(
    '/learning/quizzes',
    true,
    pendingCount > 0 ? 3000 : 60000,
  );

  return (
    <>
      <Heading title="Assessments" description="Take a knowledge check or review your completed attempts." />
      {pendingCount > 0 && (
        <article className="card stack spaced" aria-live="polite">
          <strong>AI is preparing {pendingCount} lesson assessment(s)…</strong>
          <small>
            {statusQuery.data?.jobs.filter(j => !['AWAITING_TRANSCRIPT', 'FAILED'].includes(j.status)).map(j => `${j.courseTitle} · Day ${j.lessonDay} (${j.progress}%)`).join(' · ')
              || 'Extracting uploaded material and generating questions. This page refreshes automatically.'}
          </small>
        </article>
      )}
      {awaitingCount > 0 && (
        <article className="card stack spaced">
          <strong>{awaitingCount} video lesson(s) awaiting transcript or captions</strong>
          <small>Assessments for videos without captions are held cleanly until transcripts or study notes are available.</small>
        </article>
      )}
      <Data query={query}>
        {items => items.length ? (
          <div className="stack">
            {items.map(quiz => <StudentAssessmentCard key={quiz.id} quiz={quiz} ReleaseBadge={ReleaseBadge} />)}
          </div>
        ) : pendingCount > 0 ? (
          <div className="skeleton" aria-label="Generating assessment" />
        ) : awaitingCount > 0 ? (
          <Empty>Uploaded video lessons are awaiting captions or transcripts before assessments can be generated.</Empty>
        ) : (
          <Empty>No assessments are available.</Empty>
        )}
      </Data>
    </>
  );
}
function StudentAttendance() {
  const query = useData<{ lesson: { id: string; day: number; title: string }; status: string }[]>('/learning/attendance');
  return <><Heading title="Your attendance" /><Data query={query}>{items => {
    const total = items.filter(item => item.status !== 'EXCUSED').length;
    const present = items.filter(item => item.status === 'PRESENT').length;
    return items.length ? <div className="card list"><h2>{total ? Math.round(100 * present / total) + '% attendance' : 'All recorded days excused'}</h2>{items.map(item => <div className="list-row" key={item.lesson.id}><strong>Day {item.lesson.day} · {item.lesson.title}</strong><span className="tag">{item.status.toLowerCase()}</span></div>)}</div> : <Empty>No attendance has been recorded yet.</Empty>;
  }}</Data></>;
}
function StudentCertificates({ courses }: { courses: Course[] }) {
  const query = useData<Certificate[]>('/learning/certificates');
  const [error, setError] = useState('');
  const action = useAction();
  return <><Heading title="Certificates" description="Complete every lesson and pass the required assessments to claim your record of completion." /><div className="actions">{courses.map(course => <button className="button primary" key={course.id} disabled={action.pending} onClick={() => action.run({ path: '/learning/certificates/' + course.id, method: 'POST' })}><Award size={18} /> Claim certificate</button>)}</div><Feedback action={action} /><Status error={error} /><Data query={query}>{items => items.length ? <div className="stack spaced">{items.map(item => <article className="card" key={item.id}><h2>{item.courseTitle}</h2><p>{item.studentName} · {formatDate(item.issuedAt)}</p>{item.revokedAt ? <span className="tag">Revoked</span> : <div className="actions"><button className="button secondary" onClick={() => void download('/learning/certificates/' + item.id + '/pdf', 'certificate-' + item.id + '.pdf').catch(failure => setError(failure.message))}><Download size={17} /> Download PDF</button><Link to={'/verify/' + item.id}>Verify certificate</Link></div>}</article>)}</div> : <Empty>No certificates have been issued.</Empty>}</Data></>;
}
