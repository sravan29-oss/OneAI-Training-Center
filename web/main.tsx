import { Suspense, lazy, useCallback, useEffect, useRef, useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { Navigate, Route, Routes, useLocation } from 'react-router-dom';
import { api, forgetSessionAccount, installSession, onAuthExpired, onSessionRefreshed, portalRoleHintKey, renewSessionIfNeeded, resetSessionCache, restoreSession, setToken, type Session, type User } from './api';
import { Access, Public, Verification } from './public';
import { ServerError, SessionLoading } from './ui';
import './styles.css';
import './premium.css';
import './public-experience.css';

import { Auth, type AuthStatus } from './auth-context';

const Portal = lazy(() => import('./portal').then(module => ({ default: module.Portal })));

function readRoleHint(): 'student' | 'faculty' | 'admin' | null {
  try {
    const val = sessionStorage.getItem(portalRoleHintKey);
    return val === 'admin' || val === 'faculty' || val === 'student' ? val : null;
  } catch {
    return null;
  }
}
function saveRoleHint(role?: string | null) {
  try {
    if (role) sessionStorage.setItem(portalRoleHintKey, role.toLowerCase());
    else sessionStorage.removeItem(portalRoleHintKey);
  } catch {}
}
function ProtectedPortal({
  status,
  user,
  signedOut,
  error,
  onRetry,
}: {
  status: AuthStatus;
  user: User | null;
  signedOut: boolean;
  error: string;
  onRetry: () => void;
}) {
  const location = useLocation();
  if (status === 'loading') return <SessionLoading />;
  if (status === 'error') {
    return (
      <main className="loading-shell">
        <ServerError
          title="Unable to restore session"
          message={error || 'Temporary connection failure while verifying your login. Your session cookie was not cleared.'}
          onRetry={onRetry}
          homeTo="/"
        />
      </main>
    );
  }
  if (status === 'authenticated' && user) {
    return (
      <Suspense fallback={<SessionLoading label="Loading training portal…" />}>
        <Portal key={user.id + ':' + user.roleName} />
      </Suspense>
    );
  }
  if (signedOut) return <Navigate to="/" replace />;
  const role = readRoleHint() ?? 'student';
  const fullPath = location.pathname + location.search + location.hash;
  const expiredQuery = status === 'expired' ? '&reason=expired' : '';
  return <Navigate to={'/login/' + role + '?next=' + encodeURIComponent(fullPath) + expiredQuery} replace />;
}

export function App() {
  const [user, setUser] = useState<User | null>(null);
  const [status, setStatus] = useState<AuthStatus>('loading');
  const [authError, setAuthError] = useState('');
  const [signedOut, setSignedOut] = useState(false);
  const cache = useQueryClient();
  const location = useLocation();
  const identity = useRef('');
  const acceptSession = useCallback((session: Session) => {
    const next = session.user.id + ':' + session.user.roleName;
    if (identity.current && identity.current !== next) cache.clear();
    identity.current = next;
    saveRoleHint(session.user.roleName);
    setUser(session.user);
    setStatus('authenticated');
  }, [cache]);

  const runRestore = useCallback((force = false) => {
    setStatus('loading');
    setAuthError('');
    let active = true;
    restoreSession(force)
      .then(({ session, expired }) => {
        if (!active) return;
        if (session) {
          acceptSession(session);
        } else {
          const hadRoleHint = Boolean(readRoleHint());
          setUser(null);
          setStatus(expired || hadRoleHint ? 'expired' : 'unauthenticated');
        }
      })
      .catch(err => {
        if (!active) return;
        setAuthError(err instanceof Error ? err.message : 'Network error');
        setStatus('error');
      });
    return () => { active = false; };
  }, [acceptSession]);

  useEffect(() => runRestore(false), [runRestore]);

  useEffect(() => {
    const offExpired = onAuthExpired(() => {
      cache.clear();
      identity.current = '';
      setUser(null);
      setStatus('expired');
    });
    const offRefreshed = onSessionRefreshed(acceptSession);
    return () => {
      offExpired();
      offRefreshed();
    };
  }, [acceptSession, cache]);

  useEffect(() => {
    if (status !== 'authenticated') return;
    const renew = () => {
      if (document.hidden || !navigator.onLine) return;
      void renewSessionIfNeeded().catch(() => {
        // Keep the current session during an outage. The next tick or protected request can retry.
      });
    };
    const timer = window.setInterval(renew, 30_000);
    document.addEventListener('visibilitychange', renew);
    window.addEventListener('online', renew);
    return () => {
      window.clearInterval(timer);
      document.removeEventListener('visibilitychange', renew);
      window.removeEventListener('online', renew);
    };
  }, [status]);

  useEffect(() => { window.scrollTo(0, 0); }, [location.pathname]);

  const enter = (session: Session) => {
    cache.clear();
    installSession(session);
    resetSessionCache(session);
    setSignedOut(false);
    setAuthError('');
    acceptSession(session);
  };
  const exit = async () => {
    await api('/auth/logout', { method: 'POST' });
    cache.clear();
    setToken('');
    forgetSessionAccount();
    identity.current = '';
    resetSessionCache(null);
    saveRoleHint(null);
    setSignedOut(true);
    setUser(null);
    setStatus('unauthenticated');
  };

  return (
    <Auth.Provider value={{ user, status, loading: status === 'loading', enter, update: setUser, exit }}>
      <Routes>
        <Route path="/login" element={<Navigate to="/login/student" replace />} />
        <Route path="/login/:role" element={<Access />} />
        <Route path="/admin" element={<Navigate to="/login/admin" replace />} />
        <Route path="/admin/login" element={<Navigate to="/login/admin" replace />} />
        <Route path="/faculty/login" element={<Navigate to="/login/faculty" replace />} />
        <Route path="/student/login" element={<Navigate to="/login/student" replace />} />
        <Route path="/app/admin/login" element={<Navigate to="/login/admin" replace />} />
        <Route path="/app/faculty/login" element={<Navigate to="/login/faculty" replace />} />
        <Route path="/app/student/login" element={<Navigate to="/login/student" replace />} />
        <Route path="/register" element={<Access register />} />
        <Route path="/verify" element={<Verification />} />
        <Route path="/verify/:id" element={<Verification />} />
        <Route
          path="/app/*"
          element={
            <ProtectedPortal
              status={status}
              user={user}
              signedOut={signedOut}
              error={authError}
              onRetry={() => { runRestore(true); }}
            />
          }
        />
        <Route path="/*" element={<Public />} />
      </Routes>
    </Auth.Provider>
  );
}

