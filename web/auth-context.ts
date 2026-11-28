import { createContext, useContext } from 'react';
import type { Session, User } from './api';

export type AuthStatus = 'loading' | 'authenticated' | 'unauthenticated' | 'expired' | 'error';
export const Auth = createContext<{
  user: User | null;
  status: AuthStatus;
  loading: boolean;
  enter: (session: Session) => void;
  update: (user: User) => void;
  exit: () => Promise<void>;
}>(null!);

export const useAuth = () => useContext(Auth);
