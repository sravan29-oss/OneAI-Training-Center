import { lazy, Suspense, useEffect, useState } from 'react';
import { Link, NavLink, Navigate, Route, Routes, useLocation, useNavigate, useParams } from 'react-router-dom';
import { ArrowRight, Check, ChevronDown, ClipboardCheck, Code2, Languages, Layers, Menu, Sparkles, X } from 'lucide-react';
import { formatDate, send, useAction, useData, type Certificate, type Course, type Role, type Session } from './api';
import { useAuth } from './auth-context';
import { CourseThumbnail } from './course-thumbnail';
import { Brand, Data, Empty, Feedback, Heading, PageNotFound, PasswordField, Status, formValues } from './ui';

const LandingPage = lazy(() => import('./landing'));
const navigation = [['Home', '/'], ['Programs', '/program'], ['Learning Experience', '/methodology'], ['Curriculum', '/curriculum'], ['About', '/about'], ['Contact', '/contact']];
const benefits = [
  { title: 'Practice every day', body: 'Apply each concept to a guided exercise, then use assessments to check your progress.', Icon: ClipboardCheck },
  { title: 'Learn in two languages', body: 'Switch between English and Telugu theory as you work through each daily lesson.', Icon: Languages },
  { title: 'Build a final project', body: 'Use the tools from class to solve a problem, test the results, and present your work.', Icon: Code2 },
];
function Curriculum() {
  const courses = useData<Course[]>('/courses');
  return <Data query={courses}>{items => items.length ? <div className="stack">{items.map(course => <PublicCourseOverview key={course.id} course={course} />)}</div> : <Empty>No courses available yet. New training programs will be announced soon.</Empty>}</Data>;
}

function PublicCourseOverview({ course, detail = false }: { course: Course; detail?: boolean }) {
  const { user } = useAuth();
  return <div className="stack">
    <article className="card public-curriculum-card" id={'course-' + course.id}>
      <div className="public-curriculum-row">
        <CourseThumbnail course={course} className="public-curriculum-cover" />
        <div className="public-curriculum-body">
          {!detail && <h2><Link to={'/courses/' + encodeURIComponent(course.slug)}>{course.title}</Link></h2>}
          <div className="actions public-course-meta">
            {course.level && <span className="tag">{course.level}</span>}
            {course.category && <span className="tag">{course.category}</span>}
            {course.languages && <span className="tag">{course.languages}</span>}
            <span className="tag">{course.duration} days</span>
          </div>
          <p>{course.description}</p>
          {course.objectives && <small>{course.objectives}</small>}
          <div className="actions spaced">
            <Link
              className="button primary"
              to={user ? '/app/courses' : course.enrollmentOpen !== false ? '/register?course=' + encodeURIComponent(course.id) : '/contact'}
            >
              {user ? 'Open in portal' : course.enrollmentOpen !== false ? 'Explore course & enroll' : 'Contact training center'} <ArrowRight size={16} />
            </Link>
          </div>
        </div>
      </div>
    </article>
    {course.modules.length > 0 && <div className="curriculum">{course.modules.map(module => <details key={module.id}><summary><span className="week">Week {module.position}</span><strong>{module.title}</strong><span className="muted">{module.lessons.length} lessons</span><ChevronDown size={18} /></summary><ol>{module.lessons.map(lesson => <li key={lesson.id}><span>Day {lesson.day}</span>{lesson.title}</li>)}</ol></details>)}</div>}
  </div>;
}

function CoursePageHead({ course }: { course?: Course }) {
  useEffect(() => {
    const applied = course ? document.createElement('link') : document.createElement('meta');
    const previousTitle = document.title;
    const previousCanonical = document.querySelector('link[rel="canonical"]');
    const homeSchema = document.getElementById('website-structured-data');
    previousCanonical?.remove();
    homeSchema?.remove();
    if (course) {
      document.title = `${course.title} | One AI Training Center`;
      applied.setAttribute('rel', 'canonical');
      applied.setAttribute('href', 'https://one-ai-training-center.vercel.app/courses/' + encodeURIComponent(course.slug));
    } else {
      document.title = 'Course unavailable | One AI Training Center';
      applied.setAttribute('name', 'robots');
      applied.setAttribute('content', 'noindex');
    }
    document.head.append(applied);
    return () => {
      applied.remove();
      if (previousCanonical) document.head.append(previousCanonical);
      if (homeSchema) document.head.append(homeSchema);
      document.title = previousTitle;
    };
  }, [course?.slug, course?.title]);
  return null;
}

function PublicCoursePage() {
  const { slug } = useParams();
  const courses = useData<Course[]>('/courses');
  return <section className="wrap public-section"><Data query={courses}>{items => {
    const course = items.find(item => item.slug === slug);
    return <>
      <CoursePageHead course={course} />
      {course ? <>
        <Heading title={course.title}><Link className="button secondary" to="/curriculum">Browse curriculum</Link></Heading>
        <PublicCourseOverview course={course} detail />
      </> : <PageNotFound homeTo="/curriculum" homeLabel="Browse available courses" />}
    </>;
  }}</Data></section>;
}

function HeroPreview() {
  return <div className="hero-visual" aria-label="One AI Training Center learning workspace">
    <div className="illustration-orbit orbit-1" /><div className="illustration-orbit orbit-2" /><Sparkles className="illustration-sparkle" size={32} />
    <div className="preview-window"><div className="preview-top"><span /><span /><span /><small>Learning workspace</small></div>
      <div className="preview-main"><span className="preview-mark"><Sparkles size={24} /></span><strong>Structured lessons,<br />built by your instructors.</strong>
        <div className="prompt-example"><span>Bilingual studio</span><p>Study lessons in English and Telugu with interactive labs, PDFs, video lectures, and AI Tutor support.</p></div>
        <div className="preview-check"><Check size={15} /> Sequential mastery & faculty review</div>
      </div>
    </div>
    <div className="hero-float"><span><Layers size={20} /></span><div><strong>Instructor-led LMS</strong><small>Guided modules, quizzes & projects</small></div></div>
  </div>;
}
function Benefits() { return <div className="benefits">{benefits.map(({ title, body, Icon }) => <article className="card" key={title}><span className="feature-icon"><Icon size={23} /></span><h3>{title}</h3><p>{body}</p></article>)}</div>; }
function Contact() {
  const action = useAction();
  return <section className="wrap public-section public-contact"><Heading title="Contact the training center" description="Ask about enrollment, the curriculum, or access to your portal." /><form className="card form" onSubmit={event => action.run({ path: '/contact', method: 'POST', data: Object.fromEntries(formValues(event)) })}><label>Name<input name="name" required maxLength={180} /></label><label>Email<input type="email" name="email" required /></label><label>Message<textarea name="body" required rows={6} /></label><button className="button primary" disabled={action.pending}>Send message</button><Feedback action={action} /></form></section>;
}
export function Public() {
  const [menu, setMenu] = useState(false);
  const { user } = useAuth();
  return <div className="public-site"><header className="site-header"><div className="wrap site-nav"><Brand /><button className="icon-button mobile-menu" aria-label={menu ? 'Close navigation' : 'Open navigation'} aria-expanded={menu} onClick={() => setMenu(!menu)}>{menu ? <X /> : <Menu />}</button><nav className={menu ? 'nav-open' : ''} aria-label="Main navigation">{navigation.map(([label, path]) => <NavLink key={path} to={path} end={path === '/'} onClick={() => setMenu(false)}>{label}</NavLink>)}{!user && <Link className="mobile-signin" to="/login/student">Student sign in</Link>}</nav><div className="header-actions">{user ? <Link className="button primary" to="/app">Open portal</Link> : <><Link className="text-link" to="/login/student">Student Login</Link><Link className="button primary gradient-button" to="/register">Get Started</Link></>}</div></div></header>
    <main><Routes>
      <Route index element={<Suspense fallback={<div className="skeleton" aria-label="Loading homepage" />}><LandingPage /></Suspense>} />
      <Route path="curriculum" element={<section className="wrap public-section"><Heading title="Courses & curriculum" description="Published training programs created by One AI Training Center administrators." /><Curriculum /></section>} />
      <Route path="courses/:slug" element={<PublicCoursePage />} />
      <Route path="program" element={<section className="wrap public-section"><Heading title="Training programs" description="Instructor-authored courses with bilingual lessons, PDFs, videos, quizzes, and assignments." /><Curriculum /><div className="actions spaced"><Link to="/curriculum" className="button secondary">Browse curriculum</Link><Link to="/benefits">Course benefits</Link><Link to="/methodology">Learning methodology</Link><Link to="/register" className="button primary">Create student account</Link></div></section>} />
      <Route path="about" element={<section className="wrap public-section"><Heading title="About One AI Training Center" description="A practical AI training program for beginners and working learners." /><div className="card prose"><h2>Learn by doing</h2><p>The training center teaches learners how to use and evaluate AI in day-to-day work. The course starts with model basics and builds toward a project you can demonstrate, test, and explain.</p><div className="actions"><Link to="/program">Explore the program</Link><Link to="/methodology">See how lessons work</Link></div></div></section>} />
      <Route path="benefits" element={<section className="wrap public-section"><Heading title="Course benefits" description="Develop skills you can demonstrate with completed exercises and a final project." /><Benefits /><article className="card prose spaced"><h2>Certificate of completion</h2><p>Eligible learners can download a certificate after completing the course and passing the required assessments. Each issued certificate has a public verification ID.</p><Link to="/verify">Verify a certificate</Link></article></section>} />
      <Route path="methodology" element={
        <section className="wrap public-section">
          <Heading title="Learning methodology" description="Study the concept, use it on a concrete example, then review your work." />
          <article className="methodology-steps prose">
            <section><h2>Daily lessons</h2><p>Read the theory in English or Telugu, follow a tool demonstration, and try the exercise using the supplied sample input. Keep evidence of what worked and evaluate how the output changes when you change the input.</p></section>
            <section><h2>Weekly review</h2><p>Take timed assessments and read the explanations. Submit practical work for faculty review and use the feedback to improve the next exercise.</p></section>
            <section><h2>Final project</h2><p>Build a small AI-powered workflow around a measurable task, test it on fresh cases, and present the results and limitations.</p></section>
          </article>
          <Link className="button secondary spaced" to="/curriculum">Browse the daily lessons <ArrowRight size={16} aria-hidden="true" /></Link>
        </section>
      } />
      <Route path="contact" element={<Contact />} />
      <Route path="*" element={<section className="wrap public-section"><PageNotFound homeTo="/" homeLabel="Back to home" /></section>} />
    </Routes></main>
    <footer className="site-footer">
      <div className="wrap footer-inner">
        <Brand />
        <nav aria-label="Footer navigation">
          <div><Link to="/program">Programs</Link><Link to="/methodology">Learning Experience</Link><Link to="/contact">Contact</Link></div>
          <div><Link to="/verify">Verify a certificate</Link><Link to="/login/faculty">Faculty login</Link><Link to="/login/admin">Admin login</Link></div>
        </nav>
      </div>
    </footer>
  </div>;
}
const roles = ['student', 'faculty', 'admin'];
function safeNextPath(raw: string | null) {
  return raw && /^\/app(?:\/|\?|#|$)/.test(raw) && !/[\\\u0000-\u001f]/.test(raw) ? raw : '/app';
}
export function Access({ register = false }: { register?: boolean }) {
  const role = useParams().role ?? 'student';
  const { user, enter, loading } = useAuth();
  const navigate = useNavigate();
  const location = useLocation();
  const queryParams = new URLSearchParams(location.search);
  const selectedCourseId = register ? queryParams.get('course') : null;
  const nextPath = safeNextPath(queryParams.get('next'));
  const expired = queryParams.get('reason') === 'expired';
  const [error, setError] = useState('');
  const [pending, setPending] = useState(false);
  if (!roles.includes(role)) return <Navigate to="/login/student" replace />;
  if (user && (register || user.roleName === role.toUpperCase())) return <Navigate to={nextPath} replace />;
  return <main className="auth-layout"><div className="auth-main"><Brand /><div className="auth-form">
    <Heading title={register ? 'Create your student account' : role[0].toUpperCase() + role.slice(1) + ' sign in'} description={register ? 'Create your account to join courses assigned by One AI Training Center.' : 'Sign in to access your training portal.'} />
    {expired && !error && <Status error="Your session has expired. Please sign in again to continue." />}
    {user && !register && <Status message={`Currently signed in as ${user.roleName.toLowerCase()} (${user.email}). Signing in here will switch to ${role}.`} />}
    <form className="form" onSubmit={async event => {
      const values = Object.fromEntries(formValues(event));
      const payload = register ? { ...values, ...(selectedCourseId ? { courseId: selectedCourseId } : {}) } : { ...values, role: role.toUpperCase() as Role };
      setPending(true); setError('');
      try {
        const session = await send<Session>(register ? '/auth/register' : '/auth/login', 'POST', payload);
        enter(session); navigate(nextPath, { replace: true });
      } catch (failure) { setError((failure as Error).message); } finally { setPending(false); }
    }}>
      {register && <label>Full name<input name="name" autoComplete="name" required maxLength={180} /></label>}
      <label>Email address<input name="email" type="email" autoComplete="email" required /></label>
      <PasswordField key={register ? 'register' : role} newAccount={register} exactLength={register ? 8 : undefined} hint={register ? 'Use exactly 8 characters. Any characters are allowed.' : undefined} />
      <Status error={error} /><button className="button primary" disabled={pending || loading}>{pending ? 'Please wait…' : register ? 'Create account' : 'Sign in'}</button>
    </form>
    <div className="actions auth-links">{register ? <Link to="/login/student">Already enrolled? Sign in</Link> : <>{role === 'student' && <Link to="/register">Create student account</Link>}{roles.filter(value => value !== role).map(value => <Link key={value} to={{ pathname: '/login/' + value, search: location.search }}>{value[0].toUpperCase() + value.slice(1)} login</Link>)}</>}</div>
  </div></div><aside className="auth-aside"><HeroPreview /></aside></main>;
}
export function Verification() {
  const { id = '' } = useParams();
  const navigate = useNavigate();
  const query = useData<Certificate>('/certificates/' + encodeURIComponent(id), !!id);
  return <div className="certificate-page"><header className="site-header"><div className="wrap site-nav"><Brand /></div></header><main className="wrap public-section"><Heading title="Verify a certificate" description="Enter the certificate ID printed on a One AI Training Center certificate." /><form className="card form" key={id} onSubmit={event => { const value = String(formValues(event).get('id')).trim(); if (value) navigate('/verify/' + encodeURIComponent(value)); }}><label>Certificate ID<input name="id" required maxLength={80} defaultValue={id} /></label><button className="button primary">Verify certificate</button></form>{id && <Data query={query}>{item => <article className="card spaced"><h2>{item.studentName}</h2><p>{item.courseTitle} · {item.duration} days</p><p>Issued {formatDate(item.issuedAt)}</p><Status message="Verified certificate" /></article>}</Data>}</main></div>;
}

