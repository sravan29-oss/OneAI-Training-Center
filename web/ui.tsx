import { useId, useState, type FormEvent, type ReactNode } from 'react';
import { Link } from 'react-router-dom';
import { CircleCheck, CircleX, Eye, EyeOff, FileWarning, Inbox, RefreshCw, ShieldAlert, WifiOff } from 'lucide-react';
import { ApiError, isTemporaryError, type useAction } from './api';

export function Brand() {
  return <Link to="/" className="brand" aria-label="One AI Training Center home"><img src="/one-ai-logo.webp" alt="One AI Training Center — Learn, Build, Practice, Grow" /></Link>;
}
export function Heading({ title, description, children }: { title: string; description?: string; children?: ReactNode }) {
  return <header className="page-title"><div><h1>{title}</h1>{description && <p>{description}</p>}</div>{children}</header>;
}
export function Empty({ children }: { children: ReactNode }) {
  return <div className="empty"><Inbox size={25} /><p>{children}</p></div>;
}
export function Status({ error, message }: { error?: string; message?: string }) {
  if (!error && !message) return null;
  return <p className={'status ' + (error ? 'status-error' : 'status-ok')} role={error ? 'alert' : 'status'}>{error ? <CircleX size={17} /> : <CircleCheck size={17} />}{error || message}</p>;
}
export function SessionLoading({ label = 'Restoring your training session…' }: { label?: string }) {
  return (
    <main className="loading-shell">
      <div className="card" style={{ maxWidth: 440, width: '100%', textAlign: 'center' }} role="status" aria-live="polite">
        <div className="skeleton" aria-label="Loading" style={{ marginBottom: 14 }} />
        <strong>{label}</strong>
      </div>
    </main>
  );
}
export function AccessDenied({
  message = 'You do not have permission to open this page with your current account.',
  role,
  required,
  nextPath,
  homeTo = '/app',
}: {
  message?: string;
  role?: string;
  required?: string;
  nextPath?: string;
  homeTo?: string;
}) {
  const loginRole = required?.toLowerCase() === 'admin' || required?.toLowerCase() === 'faculty' ? required.toLowerCase() : 'admin';
  const switchUrl = '/login/' + loginRole + (nextPath ? '?next=' + encodeURIComponent(nextPath) : '');
  return (
    <section className="card empty" role="alert">
      <ShieldAlert size={28} />
      <h2>Access denied</h2>
      <p>{message}</p>
      {role && required && <small>Signed in as <strong>{role.toLowerCase()}</strong>. This page is restricted to <strong>{required}</strong>.</small>}
      <div className="actions spaced">
        <Link to={homeTo} className="button primary">Return to overview</Link>
        {nextPath && <Link to={switchUrl} className="button secondary">Switch to {loginRole} sign in</Link>}
      </div>
    </section>
  );
}
export function PageNotFound({
  title = 'Page not found',
  message = 'The requested page or resource could not be found.',
  homeTo = '/app',
  homeLabel = 'Return to overview',
}: {
  title?: string;
  message?: string;
  homeTo?: string;
  homeLabel?: string;
}) {
  return (
    <section className="card empty">
      <FileWarning size={28} />
      <h2>{title}</h2>
      <p>{message}</p>
      <div className="actions spaced">
        <Link to={homeTo} className="button primary">{homeLabel}</Link>
      </div>
    </section>
  );
}
export function ServerError({
  title = 'Temporary server or connection error',
  message = 'We could not complete your request right now. Your session is preserved — please retry.',
  onRetry,
  homeTo = '/app',
}: {
  title?: string;
  message?: string;
  onRetry?: () => void;
  homeTo?: string;
}) {
  return (
    <section className="card empty" role="alert">
      <WifiOff size={28} />
      <h2>{title}</h2>
      <p>{message}</p>
      <div className="actions spaced">
        {onRetry && (
          <button type="button" className="button primary" onClick={onRetry}>
            <RefreshCw size={15} /> Retry
          </button>
        )}
        <Link to={homeTo} className="button secondary">Return to overview</Link>
      </div>
    </section>
  );
}
export function Data<T>({ query, children }: { query: { isPending: boolean; error: Error | null; data: T | undefined; refetch?: () => unknown }; children: (data: T) => ReactNode }) {
  if (query.isPending) return <div className="skeleton" aria-label="Loading" />;
  if (query.error) {
    if (query.error instanceof ApiError) {
      if (query.error.status === 403) return <AccessDenied message={query.error.message} />;
      if (query.error.status === 404) return <PageNotFound title="Resource not found" message={query.error.message} />;
      if (query.error.status === 401) {
        return <Status error={query.error.message || 'Please sign in again.'} />;
      }
    }
    if (isTemporaryError(query.error)) {
      const refetch = query.refetch;
      return <ServerError message={query.error.message || 'Unable to reach the training server.'} onRetry={refetch ? () => void refetch() : undefined} />;
    }
    return <Status error={query.error.message} />;
  }
  return query.data === undefined ? null : <>{children(query.data)}</>;
}
export function formValues(event: FormEvent<HTMLFormElement>) {
  event.preventDefault();
  return new FormData(event.currentTarget);
}
export function Feedback({ action }: { action: ReturnType<typeof useAction> }) {
  return <Status error={action.error} message={action.message} />;
}
export function Meter({ value }: { value: number }) {
  return <progress className="meter" value={value} max={100}>{value}%</progress>;
}
export function PasswordField({ label = 'Password', newAccount = false, exactLength, hint }: { label?: string; newAccount?: boolean; exactLength?: number; hint?: string }) {
  const id = useId();
  const [visible, setVisible] = useState(false);
  return <div className="password-field">
    <label htmlFor={id}>{label}</label>
    <div className="password-input">
      <input id={id} name="password" type={visible ? 'text' : 'password'} autoComplete={newAccount ? 'new-password' : 'current-password'} minLength={exactLength ?? (newAccount ? 12 : undefined)} maxLength={exactLength} required aria-describedby={hint ? id + '-hint' : undefined} />
      <button className="icon-button" type="button" onClick={() => setVisible(value => !value)} aria-label={visible ? 'Hide password' : 'Show password'}>{visible ? <EyeOff size={19} /> : <Eye size={19} />}</button>
    </div>
    {hint && <small id={id + '-hint'}>{hint}</small>}
  </div>;
}

