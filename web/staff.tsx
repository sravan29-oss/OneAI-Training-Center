import { useState, type ReactNode } from 'react';
import { Link, Route, Routes, useLocation, useParams, useSearchParams } from 'react-router-dom';
import { Bar, BarChart, CartesianGrid, ResponsiveContainer, Tooltip, XAxis, YAxis } from 'recharts';
import { BookOpen, ClipboardCheck, Download, FileText, Users } from 'lucide-react';
import { download, formatDate, unlockText, useAction, useData, type AccessState, type Assignment, type Certificate, type Course, type LessonSummary, type Submission, type User } from './api';
import { AccessDenied, Data, Empty, Feedback, Heading, Meter, PageNotFound, PasswordField, Status, formValues } from './ui';
import { blankQuestion, QuizFields } from './staff-content';
import { VisualCourseBuilder } from './course-builder';
import { AdminAssessmentQuickGenerator, AutoAssessmentSettingsPanel, LessonAutoAssessmentPanel } from './assessments-admin';
import { CourseMaterialGenerator } from './course-material-generator';
import { FacultyDoubtsPage } from './tutor-panel';

type Action = ReturnType<typeof useAction>;
type Enrollment = {
  id: string;
  studentId: string;
  courseId: string;
  facultyId: string | null;
  faculty: { user: User } | null;
  startAt: string;
  createdAt: string;
  revokedAt: string | null;
  course: Pick<Course, 'title' | 'published' | 'archived' | 'status' | 'isSystemSeed'> & { createdById: string | null };
  user: User;
  completed: number;
  progressPercent: number;
  attendance: number | null;
  assessments: number;
  average: number | null;
  lessonOverrides?: { lessonId: string; reason: string }[];
  weekProgress: {
    id: string;
    title: string;
    position: number;
    total: number;
    completed: number;
    access: AccessState;
    lessons?: { id: string; day: number; title: string; completed: boolean; completedAt?: string | null;
      readings?: { resourceKey: string; title: string; openedAt: string | null; confirmedAt: string | null;
        verificationMethod: string | null; pagesViewed: number[]; viewingSeconds: number }[] }[];
  }[];
};
type StaffQuiz = { id: string; title: string; durationSeconds: number; passPercent: number; maxAttempts: number; required: boolean; lesson: LessonSummary; _count: { attempts: number }; questions: { text: string; explanation: string; difficulty: string; options: { text: string; correct: boolean }[] }[] };
type Overview = { students: number; courses: number; lessons: number; assignments: number; quizzes: number; faculty?: number; progress: { day: number; count: number }[]; attendance: { status: string; _count: number }[] };
const text = (values: FormData, field: string) => String(values.get(field) ?? '');
const allLessons = (courses: Course[]) => courses.filter(course => !course.archived).flatMap(course => course.modules.flatMap(module => module.lessons));
function Form({ title, action, path, method = 'POST', build, children, open = false }: { title: string; action: Action; path: string | ((data: FormData) => string); method?: string; build?: (data: FormData) => unknown; children: ReactNode; open?: boolean }) {
  const [error, setError] = useState('');
  return <details className="card expandable editor" open={open || undefined}><summary>{title}</summary><form className="form" onSubmit={event => {
    const data = formValues(event);
    try { setError(''); action.run({ path: typeof path === 'string' ? path : path(data), method, data: build ? build(data) : Object.fromEntries(data) }); }
    catch (failure) { setError((failure as Error).message); }
  }}>{children}<button className="button primary" disabled={action.pending}>Save changes</button><Status error={error} /><Feedback action={action} /></form></details>;
}
function LessonSelect({ lessons, value, onChange }: { lessons: LessonSummary[]; value?: string; onChange?: (value: string) => void }) {
  if (!lessons.length) return <Empty>No lessons are available yet. <Link to="/app/courses">Create a lesson in Courses &amp; lessons</Link> to continue.</Empty>;
  return <label>Lesson<select name="lessonId" required value={value} onChange={onChange ? event => onChange(event.target.value) : undefined}><option value="">Select a lesson</option>{lessons.map(lesson => <option key={lesson.id} value={lesson.id}>Day {lesson.day} · {lesson.title}</option>)}</select></label>;
}
export function Staff({ courses, user }: { courses: Course[]; user: User }) {
  const admin = user.roleName === 'ADMIN';
  const location = useLocation();
  const nextPath = location.pathname + location.search;
  const lessons = allLessons(courses);
  return <Routes>
    <Route index element={<StaffOverview admin={admin} />} />
    <Route path="students" element={<Students courses={courses} admin={admin} />} />
    <Route path="courses" element={<ManageCourses courses={courses} admin={admin} />} />
    <Route path="courses/:courseId" element={<ManageCourses courses={courses} admin={admin} />} />
    <Route path="studio/:lessonId" element={<ManageCourses courses={courses} admin={admin} />} />
    <Route path="courses/:courseId/studio/:lessonId" element={<ManageCourses courses={courses} admin={admin} />} />
    <Route path="lessons" element={<StaffLessonsIndex courses={courses} />} />
    <Route path="assignments" element={<ManageAssignments lessons={lessons} />} />
    <Route path="quizzes" element={<ManageQuizzes courses={courses} lessons={lessons} admin={admin} />} />
    <Route path="assessments" element={<ManageQuizzes courses={courses} lessons={lessons} admin={admin} />} />
    <Route path="doubts" element={<><Heading title="Student questions & doubts" description="Filter lesson questions by student, course, week, day, or status and respond directly." /><FacultyDoubtsPage courses={courses} user={user} /></>} />
    <Route path="attendance" element={<Attendance lessons={lessons} />} />
    <Route path="users" element={admin ? <UsersPage courses={courses} /> : <AccessDenied role={user.roleName} required="Admin" nextPath={nextPath} />} />
    <Route path="certificates" element={admin ? <ManageCertificates /> : <AccessDenied role={user.roleName} required="Admin" nextPath={nextPath} />} />
    <Route path="settings" element={admin ? <SettingsPage /> : <AccessDenied role={user.roleName} required="Admin" nextPath={nextPath} />} />
    <Route path="history" element={<AccessDenied role={user.roleName} required="Student" nextPath={nextPath} />} />
    <Route path="tutor" element={<AccessDenied role={user.roleName} required="Student" nextPath={nextPath} />} />
    <Route path="*" element={<PageNotFound homeTo="/app" homeLabel="Return to overview" />} />
  </Routes>;
}
function StaffOverview({ admin }: { admin: boolean }) {
  const query = useData<Overview>('/staff/overview');
  return <><Heading title={admin ? 'Platform overview' : 'Faculty overview'} description="Review enrollment, course activity, and attendance." /><Data query={query}>{data => <>
    <div className="metrics">{[{ label: 'Enrolled students', value: data.students, Icon: Users }, { label: 'Courses', value: data.courses, Icon: BookOpen }, { label: 'Lessons', value: data.lessons, Icon: BookOpen }, { label: 'Assignments', value: data.assignments, Icon: FileText }, { label: 'Assessments', value: data.quizzes, Icon: ClipboardCheck }, ...(admin ? [{ label: 'Faculty accounts', value: data.faculty, Icon: Users }] : [])].map(({ label, value, Icon }) => <article className="card metric" key={label}><Icon /><strong>{value}</strong><span>{label}</span></article>)}</div>
    <div className="card"><h2>Lesson completions</h2>{data.progress.length ? <ResponsiveContainer width="100%" height={270}><BarChart data={data.progress}><CartesianGrid strokeDasharray="3 3" /><XAxis dataKey="day" /><YAxis allowDecimals={false} /><Tooltip /><Bar dataKey="count" name="Completed" fill="#3156dc" radius={[5, 5, 0, 0]} /></BarChart></ResponsiveContainer> : <Empty>Completions will appear as students finish lessons.</Empty>}</div>
    <div className="card spaced"><h2>Attendance overview</h2>{data.attendance.length ? <div className="actions">{data.attendance.map(item => <span className="tag" key={item.status}>{item.status.toLowerCase()} · {item._count}</span>)}</div> : <Empty>No attendance records yet.</Empty>}</div>
  </>}</Data></>;
}
function Students({ courses, admin }: { courses: Course[]; admin: boolean }) {
  const query = useData<Enrollment[]>('/staff/students');
  const users = useData<User[]>('/staff/users', admin);
  return <><Heading title="Students and performance" description="Review course progress, assessment scores, attendance, and manual unlock overrides." />
    {admin && <Data query={users}>{accounts => <FullCourseAssignment accounts={accounts} courses={courses} />}</Data>}
    <Data query={query}>{items => items.length ? <div className="stack">{items.map(item => <EnrollmentProgress key={item.id} item={item} admin={admin} />)}</div> : <Empty>No students are assigned.</Empty>}</Data></>;
}
function FullCourseAssignment({ accounts, courses }: { accounts: User[]; courses: Course[] }) {
  const activeCourses = courses.filter(c => !c.archived);
  const [courseId, setCourseId] = useState(activeCourses[0]?.id ?? '');
  const [selected, setSelected] = useState<string[]>([]);
  const action = useAction();
  const course = activeCourses.find(item => item.id === courseId) ?? activeCourses[0];
  const lessons = course?.modules.flatMap(module => module.lessons) ?? [];
  const students = accounts.filter(item => item.roleName === 'STUDENT' && item.active);
  return <details className="card expandable" open><summary>Assign the full course</summary>
    <form className="form" onSubmit={event => {
      const data = formValues(event);
      action.run({ path: '/staff/enrollments/bulk', method: 'POST', data: { courseId: course?.id ?? courseId, studentIds: selected, facultyId: text(data, 'facultyId') || null, startAt: new Date(text(data, 'startAt') + 'T00:00:00').toISOString() } });
    }}>
      <label>Course<select value={course?.id ?? courseId} disabled={action.pending} onChange={event => { setCourseId(event.target.value); action.reset(); }} required><option value="">Select a course</option>{activeCourses.map(item => <option key={item.id} value={item.id}>{item.title}{item.published ? '' : item.status === 'REVIEW' ? ' (In review)' : ' (Draft)'}</option>)}</select></label>
      {course && <p className="muted">{course.modules.length} modules · {lessons.length} lessons · {lessons.reduce((sum, lesson) => sum + (lesson._count?.assignments ?? 0), 0)} assignments · {lessons.reduce((sum, lesson) => sum + (lesson._count?.quizzes ?? 0), 0)} quizzes per student</p>}
      {course && !course.published && (
        <p>Students will see this course after it is published. You can save the enrollment now. <Link to={'/app/courses/' + course.id}>Open course builder</Link></p>
      )}
      <label>Assigned faculty<select name="facultyId"><option value="">Unassigned</option>{accounts.filter(item => item.roleName === 'FACULTY' && item.active).map(item => <option key={item.id} value={item.id}>{item.name}</option>)}</select></label>
      <label>Course start date<input type="date" name="startAt" required defaultValue={localDate(new Date().toISOString()).slice(0, 10)} /></label>
      <fieldset className="enrollment-picker"><legend>Students · {selected.length} selected</legend>{students.length ? students.map(item => <label className="radio" key={item.id}><input type="checkbox" checked={selected.includes(item.id)} disabled={selected.length >= 100 && !selected.includes(item.id)} onChange={event => setSelected(current => event.target.checked ? [...current, item.id] : current.filter(value => value !== item.id))} />{item.name} · {item.email}</label>) : <small>Students appear here after they register.</small>}</fieldset>
      <button className="button primary" disabled={!course || !selected.length || action.pending}>Assign Full Course</button>
      <Status error={action.error} message={action.message && (course?.published ? 'Course assigned.' : 'Enrollment saved. Student access starts when you publish the course.')} />
    </form>
  </details>;
}
function EnrollmentProgress({ item, admin }: { item: Enrollment; admin: boolean }) {
  const action = useAction();
  const lessonOverrides = new Set((item.lessonOverrides ?? []).map(o => o.lessonId));
  let access = 'Student has access to the published course.';
  if (item.revokedAt) access = 'Enrollment revoked. Reassign this course to restore access.';
  else if (!item.user.active) access = 'Student account is inactive.';
  else if (item.course.archived) access = 'Course archived. Restore and publish it to resume access.';
  else if (item.course.isSystemSeed || item.course.createdById === null) access = 'Course is unavailable to students.';
  else if (item.course.published === false) {
    access = item.course.status === 'REVIEW' ? 'Course is in review. Access starts after publication.' : 'Course is a draft. Access starts after publication.';
  }
  return <details className="card expandable"><summary>{item.user.name} · {item.course.title}</summary>
    <p>{item.user.email} · {item.user.active ? 'Active' : 'Inactive'} · Starts {formatDate(item.startAt)} · {item.faculty?.user.name ?? 'Faculty unassigned'}</p>
    <p>Assigned {formatDate(item.createdAt)} · {access}</p>
    {admin && !item.revokedAt && (
      <button type="button" className="button secondary" disabled={action.pending} onClick={() => {
        if (window.confirm('Revoke this enrollment? The student will lose course access and keep their progress records.')) {
          action.run({ path: '/staff/enrollments/' + item.id + '/revoke', method: 'POST' });
        }
      }}>Revoke enrollment</button>
    )}
    <p>{item.completed} lessons completed{item.progressPercent != null && ' · ' + item.progressPercent + '% course progress'} · Attendance {item.attendance == null ? 'unrecorded' : item.attendance + '%'} · Quiz average {item.average == null ? 'unavailable' : item.average + '% across ' + item.assessments + ' attempts'}</p>
    <div className="stack">{item.weekProgress.map(week => <div className="card" key={week.id}>
      <div className="list-row">
        <div><strong>Week {week.position} · {week.title}</strong><small>{week.completed} / {week.total} lessons · {week.access.locked ? unlockText(week.access) : week.access.overridden ? 'Opened by staff' : 'Available'}</small><Meter value={week.total ? 100 * week.completed / week.total : 0} /></div>
        {!item.revokedAt && (week.access.locked || week.access.overridden) && <button className="button secondary" disabled={action.pending} onClick={() => action.run({ path: '/staff/enrollments/' + item.id + '/modules/' + week.id + '/access', method: 'PUT', data: { unlocked: !week.access.overridden } })}>{week.access.overridden ? 'Restore release rule' : 'Unlock week'}</button>}
      </div>
      {week.lessons?.some(lesson => lesson.completedAt || lesson.readings?.length) && <details className="expandable spaced">
        <summary>Lesson completion and reading activity</summary>
        <ul className="stack">
          {week.lessons.filter(lesson => lesson.completedAt || lesson.readings?.length).map(lesson => <li key={lesson.id}>
            <strong>Day {lesson.day} · {lesson.title}</strong>
            {lesson.completedAt && <p>Lesson completed {new Date(lesson.completedAt).toLocaleString()}</p>}
            {lesson.readings?.map(reading => <p key={reading.resourceKey}>
              {reading.title} · {reading.openedAt ? 'Opened ' + new Date(reading.openedAt).toLocaleString() : 'Open unrecorded'}
              {' · '}{reading.confirmedAt ? 'Confirmed by student ' + new Date(reading.confirmedAt).toLocaleString() : 'Awaiting confirmation'}
              {reading.pagesViewed.length > 0 && ' · ' + reading.pagesViewed.length + ' pages displayed'}
              {reading.viewingSeconds > 0 && ' · ' + reading.viewingSeconds + 's reported viewing'}
            </p>)}
          </li>)}
        </ul>
      </details>}
      {!item.revokedAt && week.lessons && week.lessons.length > 0 && (
        <div className="actions spaced">
          {week.lessons.map(l => {
            const isOverridden = lessonOverrides.has(l.id);
            return (
              <button
                key={l.id}
                type="button"
                className={isOverridden ? 'button primary' : 'button secondary'}
                disabled={action.pending}
                title={isOverridden ? 'Restore standard progression for Day ' + l.day : 'Manually unlock Day ' + l.day}
                onClick={() => action.run({
                  path: '/studio/enrollments/' + item.id + '/lessons/' + l.id + '/access',
                  method: 'PUT',
                  data: { unlocked: !isOverridden, reason: 'Manual staff override' },
                })}
              >
                D{l.day} {l.completed ? '✓' : isOverridden ? '· Unlocked' : ''}
              </button>
            );
          })}
        </div>
      )}
    </div>)}</div>
    <Feedback action={action} />
  </details>;
}
function UsersPage({ courses }: { courses: Course[] }) {
  const query = useData<User[]>('/staff/users');
  const allocate = useAction();
  return <><Heading title="Users and faculty" description="Create staff accounts and manage user roles and account status." /><StaffAccountForm role="admin" /><StaffAccountForm role="faculty" />
  <Data query={query}>{users => <><Form title="Assign a faculty member to a course" action={allocate} path={data => '/staff/courses/' + text(data, 'courseId') + '/faculty'}><label>Course<select name="courseId" required>{courses.map(item => <option key={item.id} value={item.id}>{item.title}</option>)}</select></label><label>Faculty<select name="facultyId" required><option value="">Select faculty</option>{users.filter(item => item.roleName === 'FACULTY' && item.active).map(item => <option key={item.id} value={item.id}>{item.name}</option>)}</select></label></Form><div className="stack">{users.map(user => <UserEditor key={user.id} user={user} />)}</div></>}</Data></>;
}
function StaffAccountForm({ role }: { role: 'admin' | 'faculty' }) {
  const action = useAction();
  return <Form title={'Create ' + role + ' account'} action={action} path={role === 'admin' ? '/staff/admins' : '/staff/faculty'}><label>Full name<input name="name" required /></label><label>Email<input name="email" type="email" required /></label><PasswordField label="Initial password" newAccount hint="Use at least 12 characters." /></Form>;
}
function UserEditor({ user }: { user: User }) {
  const action = useAction();
  return <Form title={user.name + ' · ' + user.roleName.toLowerCase()} action={action} path={'/staff/users/' + user.id} method="PATCH" build={data => {
    const values = { roleName: text(data, 'roleName'), active: data.get('active') === 'on' };
    if (!window.confirm('Apply these account access changes?')) throw new Error('Change canceled.');
    return values;
  }}><p>{user.email}</p><label>Role<select name="roleName" defaultValue={user.roleName}><option>STUDENT</option><option>FACULTY</option><option>ADMIN</option></select></label><label className="radio"><input name="active" type="checkbox" defaultChecked={user.active} />Active account</label></Form>;
}
function ManageCourses({ courses, admin }: { courses: Course[]; admin: boolean }) {
  const { courseId, lessonId } = useParams();
  return <><Heading title="Courses and lessons" description="Build structured courses, upload teaching media, author bilingual sections, and publish validated lessons." /><VisualCourseBuilder courses={courses} admin={admin} routeCourseId={courseId} routeStudioId={lessonId} /></>;
}
function StaffLessonsIndex({ courses }: { courses: Course[] }) {
  return <>
    <Heading title="Course lessons" description="Inspect lessons or open the interactive studio directly." />
    {courses.length ? <div className="stack">{courses.map(course => <article className="card stack" key={course.id}>
      <div className="list-row"><h2>{course.title}</h2><Link className="button secondary" to={'/app/courses/' + course.id}>Open course builder</Link></div>
      {course.modules.map(mod => <details key={mod.id} className="card expandable"><summary>Week {mod.position} · {mod.title} ({mod.lessons.length})</summary><div className="list spaced">{mod.lessons.map(l => <div className="list-row" key={l.id}><Link to={'/app/lessons/' + l.id}>Day {l.day} · {l.title}</Link><Link className="button secondary" to={'/app/courses/' + course.id + '?studio=' + encodeURIComponent(l.id)}>Open studio</Link></div>)}</div></details>)}
    </article>)}</div> : <Empty>No courses are available.</Empty>}
  </>;
}
function ManageAssignments({ lessons }: { lessons: LessonSummary[] }) {
  const query = useData<Assignment[]>('/staff/assignments');
  const [review, setReview] = useState<Assignment | null>(null);
  return <><Heading title="Assignments" description="Create assignments, set deadlines, and review submitted work." /><AssignmentEditor lessons={lessons} /><Data query={query}>{items => items.length ? <div className="stack">{items.map(item => <article className="card" key={item.id}><div className="list-row"><div><strong>{item.title}</strong><small>Day {item.lesson?.day} · {item.maxMarks} points · {formatDate(item.dueAt)}</small></div><button className="button secondary" onClick={() => setReview(review?.id === item.id ? null : item)}>Review submissions</button></div><AssignmentEditor lessons={lessons} assignment={item} />{review?.id === item.id && <ReviewAssignment assignment={item} />}</article>)}</div> : <Empty>No assignments are available.</Empty>}</Data></>;
}
function localDate(value: string | null | undefined) {
  if (!value) return '';
  const date = new Date(value);
  return new Date(date.getTime() - date.getTimezoneOffset() * 60_000).toISOString().slice(0, 16);
}
function AssignmentEditor({ assignment, lessons, lessonId }: { assignment?: Assignment; lessons: LessonSummary[]; lessonId?: string }) {
  const action = useAction();
  if (!assignment && !lessonId && !lessons.length) return <LessonSelect lessons={lessons} />;
  return <Form title={assignment ? 'Edit assignment · ' + assignment.title : 'Create assignment'} action={action} method={assignment ? 'PATCH' : 'POST'} path={assignment ? '/staff/assignments/' + assignment.id : data => '/staff/lessons/' + (lessonId ?? text(data, 'lessonId')) + '/assignments'} build={data => ({ title: text(data, 'title'), instructions: text(data, 'instructions'), instructionsTe: text(data, 'instructionsTe').trim() || null, maxMarks: Number(data.get('maxMarks')), dueAt: data.get('dueAt') ? new Date(text(data, 'dueAt')).toISOString() : null })}>{!assignment && !lessonId && <LessonSelect lessons={lessons} />}<label>Title<input name="title" required defaultValue={assignment?.title} /></label><label>Instructions (English)<textarea required name="instructions" rows={4} defaultValue={assignment?.instructions ?? ''} /></label><label>Instructions (Telugu)<textarea name="instructionsTe" lang="te" rows={4} defaultValue={assignment?.instructionsTe ?? ''} /></label><label>Deadline<input name="dueAt" type="datetime-local" defaultValue={localDate(assignment?.dueAt)} /></label><label>Maximum marks<input name="maxMarks" type="number" min={1} max={1000} required defaultValue={assignment?.maxMarks ?? 100} /></label></Form>;
}
function ReviewAssignment({ assignment }: { assignment: Assignment }) {
  const submissions = useData<{ user: User; submission: Submission | null }[]>('/staff/assignments/' + assignment.id + '/submissions');
  return <Data query={submissions}>{items => items.length ? <div className="stack"><p>{items.filter(item => !item.submission).length} pending submission(s)</p>{items.map(item => item.submission ? <Grade key={item.user.id} user={item.user} submission={item.submission} max={assignment.maxMarks} /> : <p key={item.user.id}>{item.user.name} · Pending</p>)}</div> : <Empty>No students are enrolled or assigned.</Empty>}</Data>;
}
function Grade({ user, submission, max }: { user: User; submission: Submission; max: number }) {
  const action = useAction();
  const [error, setError] = useState('');
  return <Form title={user.name + ' · ' + (submission.marks === null ? 'Awaiting evaluation' : 'Evaluated')} action={action} path={'/staff/submissions/' + submission.id} method="PATCH" build={data => ({ marks: Number(data.get('marks')), feedback: text(data, 'feedback') })}><p>{submission.answer}</p>{submission.fileName && <button type="button" className="button secondary" onClick={() => void download('/staff/submissions/' + submission.id + '/file', submission.fileName!).catch(failure => setError(failure.message))}><Download size={16} /> {submission.fileName}</button>}<Status error={error} /><label>Marks (maximum {max})<input name="marks" type="number" min={0} max={max} required defaultValue={submission.marks ?? ''} /></label><label>Feedback<textarea name="feedback" rows={3} required defaultValue={submission.feedback ?? ''} /></label></Form>;
}
function ManageQuizzes({ courses, lessons, admin }: { courses: Course[]; lessons: LessonSummary[]; admin: boolean }) {
  const query = useData<StaffQuiz[]>('/staff/quizzes');
  return <>
    <Heading title="Assessment management" description="Automatic AI-generated assessments from uploaded content, plus optional manual quiz controls." />
    <CourseMaterialGenerator courses={courses} admin={admin} />
    <LessonAutoAssessmentPanel admin={admin} />
    {admin && <details className="card expandable spaced">
      <summary>Generate from existing lessons</summary>
      <AdminAssessmentQuickGenerator lessons={lessons} admin={admin} />
    </details>}
    <div className="spaced">
      <QuizEditor lessons={lessons} />
    </div>
    <Data query={query}>{items => items.length ? <div className="stack">{items.map(item => <QuizEditor key={item.id} lessons={lessons} quiz={item} />)}</div> : <Empty>No quizzes are available.</Empty>}</Data>
  </>;
}
function QuizEditor({ lessons, quiz, lessonId }: { lessons: LessonSummary[]; quiz?: StaffQuiz; lessonId?: string }) {
  const action = useAction();
  const locked = !!quiz?._count.attempts;
  const saved = quiz?.questions.map(question => ({
    text: question.text, explanation: question.explanation, difficulty: question.difficulty,
    options: question.options.map(option => option.text), correct: question.options.findIndex(option => option.correct),
  }));
  const [questions, setQuestions] = useState(() => saved ?? [blankQuestion(), blankQuestion(), blankQuestion()]);
  if (!quiz && !lessonId && !lessons.length) return <LessonSelect lessons={lessons} />;
  return <Form title={quiz ? quiz.title + ' · ' + quiz._count.attempts + ' attempts' : 'Create assessment'} action={action} method={quiz ? 'PATCH' : 'POST'}
    path={quiz ? '/staff/quizzes/' + quiz.id : data => '/staff/lessons/' + (lessonId ?? text(data, 'lessonId')) + '/quizzes'}
    build={data => ({
      title: text(data, 'title'), maxAttempts: Number(data.get('maxAttempts')), required: data.get('required') === 'on',
      ...(!locked && { passPercent: Number(data.get('passPercent')), durationSeconds: Number(data.get('durationSeconds')) }),
      ...(JSON.stringify(saved) !== JSON.stringify(questions) && { questions }),
    })}>
    {!quiz && !lessonId && <LessonSelect lessons={lessons} />}
    <label>Title<input name="title" required defaultValue={quiz?.title} /></label>
    <label>Time limit (seconds)<input name="durationSeconds" type="number" min={30} max={14400} required defaultValue={quiz?.durationSeconds ?? 600} readOnly={locked} /></label>
    <label>Pass percentage<input name="passPercent" type="number" min={1} max={100} required defaultValue={quiz?.passPercent ?? 70} readOnly={locked} /></label>
    <label>Maximum attempts<input name="maxAttempts" type="number" min={1} max={20} required defaultValue={quiz?.maxAttempts ?? 3} /></label>
    <label className="radio"><input name="required" type="checkbox" defaultChecked={quiz?.required} />Required for certification</label>
    {locked && <small>Question changes apply to future attempts. Scoring and duration are fixed for this assessment.</small>}
    <QuizFields questions={questions} onChange={setQuestions} />
  </Form>;
}
function Attendance({ lessons }: { lessons: LessonSummary[] }) {
  const [searchParams, setSearchParams] = useSearchParams();
  const id = searchParams.get('lesson') ?? '';
  const select = (value: string) => {
    const next = new URLSearchParams(searchParams);
    if (value) next.set('lesson', value);
    else next.delete('lesson');
    setSearchParams(next, { replace: true });
  };
  const action = useAction();
  const query = useData<{ user: User; status: string | null }[]>('/staff/attendance/' + id, !!id);
  return <><Heading title="Daily attendance" description="Record attendance for the selected lesson." /><div className="card form"><LessonSelect lessons={lessons} value={id} onChange={select} /></div><Feedback action={action} />{id && <Data query={query}>{items => items.length ? <div className="card list spaced">{items.map(item => <div className="list-row" key={item.user.id}><strong>{item.user.name}</strong><label className="inline-label">Attendance<select aria-label={'Attendance for ' + item.user.name} value={item.status ?? ''} disabled={action.pending} onChange={event => action.run({ path: '/staff/attendance/' + id + '/' + item.user.id, method: 'PUT', data: { status: event.target.value } })}><option value="" disabled>Unrecorded</option><option value="PRESENT">Present</option><option value="ABSENT">Absent</option><option value="EXCUSED">Excused</option></select></label></div>)}</div> : <Empty>No assigned students for this lesson.</Empty>}</Data>}</>;
}
function ManageCertificates() {
  const query = useData<Certificate[]>('/staff/certificates');
  const action = useAction();
  const [error, setError] = useState('');
  return <><Heading title="Certificate management" description="Review issued certificates and manage verification status." /><Feedback action={action} /><Status error={error} /><Data query={query}>{items => items.length ? <div className="stack">{items.map(item => <article className="card" key={item.id}><h2>{item.studentName}</h2><p>{item.courseTitle} · {formatDate(item.issuedAt)}</p><div className="actions">{!item.revokedAt && <><Link to={'/verify/' + item.id}>Verify</Link><button className="button secondary" onClick={() => void download('/learning/certificates/' + item.id + '/pdf', 'certificate-' + item.id + '.pdf').catch(failure => setError(failure.message))}>Download PDF</button></>}<button className="button secondary" onClick={() => { if (window.confirm(item.revokedAt ? 'Restore this certificate?' : 'Revoke this certificate?')) action.run({ path: '/staff/certificates/' + item.id, method: 'PATCH', data: { revoked: !item.revokedAt } }); }}>{item.revokedAt ? 'Restore' : 'Revoke'}</button></div></article>)}</div> : <Empty>No certificates have been issued.</Empty>}</Data></>;
}
function TeacherVoiceDiagnostics() {
  const query = useData<import('../shared/tutor-voice').TeacherVoiceUsage>('/tutor/voice/usage', true, 30_000);
  const number = new Intl.NumberFormat('en-IN');
  const money = new Intl.NumberFormat('en-IN', { style: 'currency', currency: 'INR' });
  return <section className="card spaced">
    <h2>Teacher voice usage</h2>
    <Data query={query}>{usage => <div className="stack">
      <p><strong>{usage.provider} · {usage.model}</strong> · {usage.configured ? 'Key configured' : 'Key missing'}</p>
      <p>{number.format(usage.characters)} of {number.format(usage.dailyLimit)} characters reserved on {usage.day} (IST).</p>
      <p>Estimated cost {money.format(usage.estimatedInr)} at {money.format(usage.pricePerThousand)} per 1,000 characters before credits and tax.</p>
      <small>Each student can reserve up to {number.format(usage.userDailyLimit)} characters per day. Cached playback uses no additional character allowance.</small>
    </div>}</Data>
  </section>;
}

function SettingsPage() {
  const settings = useData<{ key: string; value: string }[]>('/staff/settings');
  const messages = useData<{ id: string; name: string; email: string; body: string; createdAt: string }[]>('/staff/contacts');
  const audit = useData<{ id: string; actor: { name: string }; action: string; target: string; createdAt: string }[]>('/staff/audit');
  const action = useAction();
  return <><Heading title="System settings" description="Set certificate eligibility, automatic AI assessment defaults, and review messages and account activity." /><Data query={settings}>{items => <Form title="Certificate attendance requirement" action={action} path="/staff/settings/certificateAttendancePercent" method="PUT" build={data => ({ value: Number(data.get('value')) })}><label>Minimum recorded attendance (%)<input name="value" type="number" required min={0} max={100} defaultValue={items.find(item => item.key === 'certificateAttendancePercent')?.value ?? '0'} /><small>Use 0 to disable the attendance threshold.</small></label></Form>}</Data><AutoAssessmentSettingsPanel /><TeacherVoiceDiagnostics /><h2 className="spaced">Contact messages</h2><Data query={messages}>{items => items.length ? <div className="stack">{items.map(item => <article className="card" key={item.id}><strong>{item.name} · {item.email}</strong><p>{item.body}</p><small>{formatDate(item.createdAt)}</small></article>)}</div> : <Empty>No contact messages.</Empty>}</Data><h2 className="spaced">Audit log</h2><Data query={audit}>{items => items.length ? <div className="card list">{items.map(item => <div className="list-row" key={item.id}><div><strong>{item.action}</strong><small>{item.actor.name} · {item.target}</small></div><span>{formatDate(item.createdAt)}</span></div>)}</div> : <Empty>No audited actions yet.</Empty>}</Data></>;
}
