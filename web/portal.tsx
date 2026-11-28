import { Suspense, lazy, useEffect, useRef, useState } from 'react';
import { Award, Bell, BookOpen, Bot, CalendarDays, ClipboardCheck, FileText, GraduationCap, HelpCircle, Layers, LayoutDashboard, LogOut, Menu, PanelLeftClose, PanelLeftOpen, Settings, Users, X } from 'lucide-react';
import { Link, NavLink, Route, Routes } from 'react-router-dom';
import { formatDate, send, useAction, useData, type Course, type User } from './api';
import { useAuth } from './auth-context';
import { Brand, Data, Empty, Heading, SessionLoading, Status, formValues } from './ui';
import { LessonPage, Student } from './student';
const Staff = lazy(() => import('./staff').then(module => ({ default: module.Staff })));

const studentNav = [
  ['', 'Overview', LayoutDashboard],
  ['courses', 'My courses', Layers],
  ['lessons', 'Lessons', BookOpen],
  ['assignments', 'Assignments', FileText],
  ['quizzes', 'Assessments', ClipboardCheck],
  ['tutor', 'AI Tutor', Bot],
  ['doubts', 'Faculty support', HelpCircle],
  ['history', 'Learning history', GraduationCap],
  ['attendance', 'Attendance', CalendarDays],
  ['certificates', 'Certificates', Award],
] as const;
const staffNav = [
  ['', 'Overview', LayoutDashboard],
  ['students', 'Students & reports', Users],
  ['courses', 'Courses & lessons', BookOpen],
  ['assignments', 'Assignments', FileText],
  ['quizzes', 'Assessments', ClipboardCheck],
  ['doubts', 'Doubts & Q&A', HelpCircle],
  ['attendance', 'Attendance', CalendarDays],
] as const;
const adminNav = [['users', 'Users & faculty', Users], ['certificates', 'Certificates', Award], ['settings', 'System settings', Settings]] as const;

export function Portal() {
  const { user, exit } = useAuth();
  if (!user) return null;
  return <PortalLayout user={user} exit={exit} />;
}
export function PortalLayout({ user, exit }: { user: User; exit: () => Promise<void> }) {
  const [menu, setMenu] = useState(false);
  const [collapsed, setCollapsed] = useState(() => { try { return localStorage.getItem('one-sidebar-collapsed') === 'true'; } catch { return false; } });
  const sidebar = useRef<HTMLElement>(null);
  const menuButton = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    if (!menu) return;
    const previousOverflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    const focusable = () => [...(sidebar.current?.querySelectorAll<HTMLElement>('a[href],button') ?? [])].filter(element => element.getClientRects().length);
    focusable()[0]?.focus();
    function keyboard(event: KeyboardEvent) {
      if (event.key === 'Escape') setMenu(false);
      if (event.key !== 'Tab') return;
      const targets = focusable();
      const first = targets[0];
      const last = targets.at(-1);
      if (event.shiftKey && document.activeElement === first) { event.preventDefault(); last?.focus(); }
      if (!event.shiftKey && document.activeElement === last) { event.preventDefault(); first?.focus(); }
    }
    document.addEventListener('keydown', keyboard);
    return () => { document.body.style.overflow = previousOverflow; document.removeEventListener('keydown', keyboard); menuButton.current?.focus(); };
  }, [menu]);
  const [error, setError] = useState('');
  const courses = useData<Course[]>('/learning/courses', true, user.roleName === 'STUDENT' ? 60000 : undefined);
  const notifications = useData<{ id: string; readAt: string | null }[]>('/learning/notifications', true, 60000);
  const unread = (notifications.data ?? []).filter(n => !n.readAt).length;
  const links = [...(user.roleName === 'STUDENT' ? studentNav : staffNav), ...(user.roleName === 'ADMIN' ? adminNav : []), ['announcements', 'Announcements', Bell] as const, ['profile', 'Profile', Settings] as const];
  return <div className={collapsed ? 'portal portal-collapsed' : 'portal'}>
    {menu && <button className="drawer-backdrop" aria-label="Close navigation overlay" tabIndex={-1} onClick={() => setMenu(false)} />}
    <aside ref={sidebar} id="portal-navigation" className={menu ? 'sidebar sidebar-open' : 'sidebar'}><div className="sidebar-brand"><Brand /><button className="icon-button mobile-menu" aria-label="Close navigation" onClick={() => setMenu(false)}><X /></button></div>
      <p className="sidebar-label">{user.roleName.toLowerCase()} portal</p>
      <nav aria-label="Portal navigation">{links.map(([path, label, Icon]) => <NavLink key={path} title={label} aria-label={label} to={path ? '/app/' + path : '/app'} end={!path} onClick={() => setMenu(false)}><Icon size={19} /><span>{label}</span></NavLink>)}</nav>
      <button className="signout" aria-label="Sign out" onClick={() => void exit().catch(failure => setError(failure.message))}><LogOut size={18} /><span>Sign out</span></button>
    </aside>
    <div className="portal-shell"><header className="portal-top"><button ref={menuButton} className="icon-button mobile-menu" aria-label="Open navigation" aria-controls="portal-navigation" aria-expanded={menu} onClick={() => setMenu(!menu)}><Menu /></button><button className="icon-button desktop-collapse" aria-label={collapsed ? 'Expand navigation' : 'Collapse navigation'} aria-controls="portal-navigation" aria-expanded={!collapsed} onClick={() => { setCollapsed(!collapsed); try { localStorage.setItem('one-sidebar-collapsed', String(!collapsed)); } catch {} }}>{collapsed ? <PanelLeftOpen size={19} /> : <PanelLeftClose size={19} />}</button><span className="portal-brand-text">One AI Training Center</span><Link to="/app/announcements" aria-label="Announcements and notifications" className="icon-button notif-btn"><Bell size={20} />{unread > 0 && <span className="notif-dot">{unread}</span>}</Link><Link to="/app/profile" className="avatar" title={user.name}>{user.name.slice(0, 1).toUpperCase()}</Link></header>
      <main className={user.roleName === 'STUDENT' ? 'portal-main student-portal' : 'portal-main'}><Status error={error} /><Routes>
        <Route path="profile" element={<Profile user={user} />} />
        <Route path="announcements" element={<Announcements user={user} courses={courses.data ?? []} />} />
        <Route path="lessons/:id" element={<Data query={courses}>{data => <LessonPage courses={data} user={user} />}</Data>} />
        <Route path="*" element={<Data query={courses}>{data => user.roleName === 'STUDENT' ? <Student courses={data} user={user} /> : <Suspense fallback={<SessionLoading label="Loading management workspace…" />}><Staff courses={data} user={user} /></Suspense>}</Data>} />
      </Routes></main>
    </div>
  </div>;
}
function Profile({ user }: { user: User }) {
  const [error, setError] = useState('');
  const [message, setMessage] = useState('');
  const { update } = useAuth();
  return <><Heading title="Your profile" description="Manage the name displayed on your training account." /><form className="card form" onSubmit={async event => { setError(''); setMessage(''); try { update(await send<User>('/auth/me', 'PATCH', Object.fromEntries(formValues(event)))); setMessage('Profile saved.'); } catch (failure) { setError((failure as Error).message); } }}><label>Full name<input name="name" defaultValue={user.name} required /></label><label>Email address<input value={user.email} readOnly /></label><label>Role<input value={user.roleName.toLowerCase()} readOnly /></label><button className="button primary">Save profile</button><Status error={error} message={message} /></form></>;
}
function Announcements({ user, courses }: { user: User; courses: Course[] }) {
  const news = useData<{ id: string; title: string; body: string; author: { name: string }; createdAt: string }[]>('/learning/announcements');
  const notifications = useData<{ id: string; message: string; readAt: string | null; createdAt: string }[]>('/learning/notifications');
  const action = useAction();
  return <><Heading title="Announcements" description="Course updates and notifications from the training center." />
    {user.roleName !== 'STUDENT' && <details className="card expandable"><summary>Publish announcement</summary><form className="form" onSubmit={event => { const data = Object.fromEntries(formValues(event)); action.run({ path: '/staff/announcements', method: 'POST', data: { ...data, courseId: data.courseId || null } }); }}><label>Audience<select name="courseId" required={user.roleName !== 'ADMIN'}>{user.roleName === 'ADMIN' && <option value="">Entire platform</option>}{courses.map(course => <option key={course.id} value={course.id}>{course.title}</option>)}</select></label><label>Title<input name="title" required /></label><label>Message<textarea name="body" rows={4} required /></label><button className="button primary" disabled={action.pending}>Publish</button></form></details>}
    <Status error={action.error} message={action.message} />
    <Data query={news}>{items => items.length ? <div className="stack">{items.map(item => <article className="card" key={item.id}><h2>{item.title}</h2><p>{item.body}</p><small>{item.author.name} · {formatDate(item.createdAt)}</small></article>)}</div> : <Empty>No announcements have been published.</Empty>}</Data>
    <h2 className="spaced">Notifications</h2><Data query={notifications}>{items => items.length ? <div className="card list">{items.map(item => <div className="list-row" key={item.id}><div><strong>{item.message}</strong><small>{formatDate(item.createdAt)}</small></div>{!item.readAt && <button className="button secondary" onClick={() => action.run({ path: '/learning/notifications/' + item.id, method: 'PATCH' })}>Mark as read</button>}</div>)}</div> : <Empty>No notifications yet.</Empty>}</Data></>;
}
