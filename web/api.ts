import { useMutation, useQuery, useQueryClient, type QueryClient, type UseQueryOptions } from '@tanstack/react-query';
import { useState } from 'react';
import { readAccessTokenExpiry } from '../shared/session';
import type { AssessmentPublishMode, AutoAssessmentPolicy, CodingSpec, ContentProcessingJobStatus } from '../shared/assessment';
import type { LessonContent } from '../shared/content';
import type { ReadinessSummary, Resource, Section } from '../shared/studio';

export type Role = 'STUDENT' | 'FACULTY' | 'ADMIN';
export type User = { id: string; name: string; email: string; roleName: Role; active?: boolean };
export type AccessState = { locked: boolean; condition: string | null; unlockAt: string | null; overridden: boolean };
export type CourseStatus = 'DRAFT' | 'REVIEW' | 'PUBLISHED' | 'ARCHIVED';
export type Course = {
  dayLearningPolicy?: import('../shared/day-learning').DayLearningPolicy | null;
  prerequisiteCourseId?: string | null;
  id: string;
  slug: string;
  title: string;
  description: string;
  duration: number;
  status?: CourseStatus;
  published: boolean;
  archived?: boolean;
  publicVisible?: boolean;
  isSystemSeed?: boolean;
  createdAt?: string;
  updatedAt?: string;
  createdBy?: { id: string; name: string; email?: string } | null;
  enrollmentOpen?: boolean;
  strictDays?: boolean;
  category?: string;
  thumbnail?: string;
  objectives?: string;
  languages?: string;
  level?: string;
  requireAllLessons?: boolean;
  requireRequiredQuizzes?: boolean;
  requireAllAssignments?: boolean;
  minAttendancePercent?: number | null;
  completionNotes?: string;
  modules: Module[];
  _count?: { enrollments: number };
  releaseMode: 'OPEN' | 'SEQUENTIAL' | 'DATE_BASED';
  enrollment?: { startAt: string; enrolledAt: string; facultyName: string | null };
};
export type AvailableCourse = {
  id: string;
  slug: string;
  title: string;
  description: string;
  thumbnail?: string;
  category?: string;
  level?: string;
  languages?: string;
  duration: number;
  enrollmentOpen: boolean;
  publicVisible?: boolean;
  published?: boolean;
  status?: CourseStatus;
  modules?: { id: string; title: string; position: number; lessons: { id: string }[] }[];
};
export type Module = { id: string; title: string; position: number; lessons: LessonSummary[]; access?: AccessState };
export type LessonSummary = {
  dayLearning?: boolean;
  materialPlan?: boolean;
  id: string;
  title: string;
  day: number;
  visible?: boolean;
  managed?: boolean;
  draftState?: string;
  aiGenerated?: boolean;
  progress?: { completedAt: string }[];
  bookmarks?: unknown[];
  access?: AccessState;
  _count?: { assignments: number; quizzes: number; files?: number };
};
export type TeachingFileMeta = {
  id: string;
  name: string;
  title: string;
  description: string;
  language: 'English' | 'Telugu' | 'Both';
  published: boolean;
  downloadable: boolean;
  position: number;
  mime: string;
  bytes: number;
  createdAt?: string;
  updatedAt?: string;
};
export type PathStepFile = Resource & {
  linkPath?: string;
  mime?: string;
  bytes?: number;
  name?: string;
};
export type VideoProgressRecord = {
  watchedSeconds: number;
  durationSeconds: number;
  maxPositionSeconds: number;
  completed: boolean;
  confirmedAt: string | null;
};
export type PathStep = Omit<Section, 'files'> & {
  category?: string;
  complete: boolean;
  locked: boolean;
  reason: string;
  statusDetail?: string;
  files: PathStepFile[];
  videoProgress?: VideoProgressRecord | null;
};
export type LessonPathState = {
  workspace: { completed: string[]; seconds: Record<string, number>; note: string; lastSection: string; visitedAt: string } | null;
  waiting: string;
  waitingReason?: string;
  remainingRequirements?: { id: string; title: string; detail: string }[];
  overallProgress?: number;
  requiredProgress?: number;
  steps: PathStep[];
};
export type Lesson = Omit<LessonSummary, 'progress'> & {
  content: LessonContent;
  sections?: PathStep[];
  path?: LessonPathState | null;
  workspace?: LessonPathState['workspace'];
  files?: TeachingFileMeta[];
  readingConfirmed?: boolean;
  assignments: Assignment[];
  quizzes: Quiz[];
  assessmentJobStatus?: { id: string; status: string; progress: number; sourceName: string; updatedAt: string } | null;
  bookmark: unknown;
  progress: { completedAt: string } | null;
};
export type StudentAssessmentStatus = {
  pendingCount: number;
  awaitingTranscriptCount: number;
  jobs: {
    id: string;
    courseId: string;
    lessonId: string;
    status: ContentProcessingJobStatus;
    progress: number;
    sourceName: string;
    courseTitle: string;
    lessonDay: number;
    lessonTitle: string;
    updatedAt: string;
  }[];
};
export type Submission = { id: string; answer: string; fileName: string | null; marks: number | null; feedback: string | null; gradedAt?: string | null; submittedAt: string };
export type Assignment = { id: string; title: string; instructions: string | null; instructionsTe?: string | null; dueAt: string | null; maxMarks: number; lesson?: LessonSummary; submissions?: Submission[]; access?: AccessState };
export type Attempt = {
  id: string;
  number: number;
  deadline: string;
  submittedAt: string | null;
  score: number | null;
  earnedMarks?: number;
  totalMarks?: number;
  passed: boolean | null;
  gradingStatus?: 'AUTO_GRADED' | 'PENDING_REVIEW' | 'EVALUATED';
  draftAnswers?: Record<string, string | { optionId?: string; textAnswer?: string }>;
};
export type Quiz = {
  id: string;
  title: string;
  passPercent: number;
  maxAttempts: number;
  attemptsRemaining?: number;
  durationSeconds: number;
  required: boolean;
  totalMarks?: number;
  revision?: number;
  generationSource?: string;
  language?: string;
  questionCount?: number;
  questionTypes?: string[];
  difficultyCounts?: { FOUNDATION: number; INTERMEDIATE: number; ADVANCED: number };
  archivedVersion?: boolean;
  courseId?: string;
  courseTitle?: string;
  moduleTitle?: string;
  attempts: Attempt[];
  lesson?: LessonSummary;
  access?: AccessState;
};
export type Option = { id: string; text: string; correct?: boolean };
export type Question = {
  id: string;
  position?: number;
  questionType?: string;
  difficulty?: string;
  marks?: number;
  topic?: string;
  sourceReference?: string;
  text: string;
  explanation?: string;
  correctAnswerText?: string;
  rubric?: string;
  codingSpec?: CodingSpec | null;
  options: Option[];
};
export type ContentProcessingJobItem = {
  id: string;
  courseId: string;
  moduleId: string;
  lessonId: string;
  contentId: string | null;
  sourceKind: string;
  sourceName: string;
  assessmentId: string | null;
  status: ContentProcessingJobStatus;
  progress: number;
  stageMessage: string;
  errorMessage: string | null;
  limitations?: string[];
  retryCount: number;
  durationMs: number | null;
  createdAt: string;
  completedAt: string | null;
  lesson?: { id: string; day: number; title: string };
  assessment?: {
    id: string;
    title: string;
    revision: number;
    isPublished: boolean;
    status: string;
    totalMarks: number;
    generationSource?: string;
  } | null;
};
export type AdminAssessmentItem = {
  preparedLesson?: import('../shared/day-learning').PreparedLesson;
  evidenceVerified?: boolean;
  id: string;
  courseId?: string | null;
  moduleId?: string | null;
  lessonId: string;
  title: string;
  generationSource: string;
  status: string;
  durationSeconds: number;
  passPercent: number;
  maxAttempts: number;
  totalMarks: number;
  required: boolean;
  isPublished: boolean;
  revision: number;
  versionGroupId?: string | null;
  archivedAt?: string | null;
  language: string;
  learningObjectives?: string[];
  keyConcepts?: string[];
  createdAt: string;
  updatedAt: string;
  lesson?: { id: string; day: number; title: string };
  course?: { id: string; title: string } | null;
  module?: { id: string; position: number; title: string } | null;
  _count?: { attempts: number };
  questions: Question[];
};
export type AutoAssessmentConfigItem = {
  enabled: boolean;
  publishMode: AssessmentPublishMode;
  policy: AutoAssessmentPolicy;
};
export type Certificate = { id: string; studentName: string; courseTitle: string; duration: number; issuedAt: string; revokedAt?: string | null };
export type Session = { user: User; accessToken: string };
export type StudioEditorData = {
  lesson: {
    id: string;
    day: number;
    title: string;
    moduleId: string;
    courseId: string;
    managed: boolean;
    visible: boolean;
    aiGenerated: boolean;
    requiresApproval: boolean;
    publishedAt: string | null;
  };
  sections: Section[];
  state: string;
  visible: boolean;
  versions: { id: string; action: string; actorId: string; createdAt: string }[];
  approvals: { id: string; status: string; notes: string; aiGenerated: boolean; createdAt: string; actor: { name: string; roleName: Role } }[];
  files: TeachingFileMeta[];
  quizzes: number;
  assignments: number;
  prerequisites: { id: string; prerequisiteLessonId: string; requireCompletion: boolean; minQuizScore: number | null; requireAssignmentApproval: boolean; prerequisiteLesson: { id: string; day: number; title: string } }[];
  courseLessons: { id: string; day: number; title: string }[];
  readiness: ReadinessSummary;
  revision: string | null;
  storageMode: string;
};
export type StudioSummary = {
  courses: number;
  modules: number;
  lessons: number;
  draftLessons: number;
  reviewLessons: number;
  approvedLessons: number;
  publishedLessons: number;
  unpublishedLessons: number;
  incompleteLessons: number;
  uploadedPdfs: number;
  totalFiles: number;
  videoLectures: number;
  totalResources: number;
  pdfResources: number;
  videoResources: number;
  students: number;
  rows: {
    id: string;
    title: string;
    day: number;
    week: number;
    moduleTitle: string;
    courseId: string;
    courseTitle: string;
    visible: boolean;
    managed: boolean;
    aiGenerated: boolean;
    state: string;
    files: number;
    pdfs: number;
    videos: number;
    ready: boolean;
    issues: string[];
  }[];
};
export type TutorMessageItem = { id: string; role: 'user' | 'assistant'; text: string; language?: string; citations?: { source: string; kind: string }[]; provider?: string; createdAt: string };
export type TutorThreadItem = { id: string; title: string; courseId?: string | null; lessonId?: string | null; language: string; updatedAt: string; lesson?: { id: string; day: number; title: string; module: { position: number; courseId: string } } | null; messages: TutorMessageItem[] };
export type FacultyDoubtReplyItem = { id: string; body: string; createdAt: string; author: { id: string; name: string; roleName: Role } };
export type FacultyDoubtItem = {
  id: string;
  studentId: string;
  lessonId: string;
  title: string;
  sectionKey: string;
  question: string;
  reply: string | null;
  status: 'OPEN' | 'ANSWERED' | 'RESOLVED';
  createdAt: string;
  updatedAt: string;
  lesson: { id: string; title: string; day: number; module: { id: string; courseId: string; position: number; title: string } };
  student?: { user: { id: string; name: string; email: string } };
  replies: FacultyDoubtReplyItem[];
};
export type CourseResourceItem = {
  learningDay?: number | null;
  completedAt?: string | null;
  id: string;
  courseId: string;
  lessonId: string | null;
  teachingFileId: string | null;
  title: string;
  description: string;
  language: 'English' | 'Telugu' | 'Both';
  kind: string;
  url: string;
  fileName?: string;
  mime?: string;
  bytes?: number;
  published: boolean;
  downloadable: boolean;
  position: number;
  teachingFile?: TeachingFileMeta | null;
  lesson?: { id: string; day: number; title: string; module: { position: number; title: string } } | null;
};

export const apiBase = import.meta.env?.VITE_API_URL?.replace(/\/$/, '') ?? '';
export const resolveApiUrl = (url: string) => (url.startsWith('/api') ? apiBase + url : url);
export const portalRoleHintKey = 'one-portal-role';
let accessToken = '';
let accessTokenExpiresAt = 0;
let accessIdentity = '';
const sessionAccountKey = 'one-portal-account';
let refreshing: Promise<RestoreOutcome> | undefined;
let bootstrapPromise: Promise<RestoreOutcome> | undefined;
const expiredListeners = new Set<() => void>();
const sessionListeners = new Set<(session: Session) => void>();

export type RestoreOutcome = { session: Session | null; expired: boolean };

export function setToken(token: string) {
  accessToken = token;
  accessTokenExpiresAt = readAccessTokenExpiry(token);
}
export function installSession(session: Session) {
  setToken(session.accessToken);
  accessIdentity = session.user.id + ':' + session.user.roleName;
  try {
    sessionStorage.setItem(sessionAccountKey, session.user.id);
  } catch (error) {
    if (!(error instanceof DOMException)) throw error;
  }
}

export function forgetSessionAccount() {
  try {
    sessionStorage.removeItem(sessionAccountKey);
  } catch (error) {
    if (!(error instanceof DOMException)) throw error;
  }
}

function expectedAccount() {
  try {
    return sessionStorage.getItem(sessionAccountKey);
  } catch (error) {
    if (!(error instanceof DOMException)) throw error;
    return null;
  }
}
export function resetSessionCache(session?: Session | null) {
  bootstrapPromise = session ? Promise.resolve({ session, expired: false }) : undefined;
}
export function onAuthExpired(listener: () => void) {
  expiredListeners.add(listener);
  return () => { expiredListeners.delete(listener); };
}
export function onSessionRefreshed(listener: (session: Session) => void) {
  sessionListeners.add(listener);
  return () => { sessionListeners.delete(listener); };
}

export class ApiError extends Error {
  constructor(public status: number, message: string) { super(message); }
}
export function isTemporaryError(error: unknown) {
  if (!(error instanceof ApiError)) return true;
  return error.status === 0 || error.status >= 500 || error.status === 429;
}
async function response(path: string, options: RequestInit = {}, token = accessToken) {
  const headers = new Headers(options.headers);
  if (token) headers.set('Authorization', 'Bearer ' + token);
  if (typeof options.body === 'string') headers.set('Content-Type', 'application/json');
  if (path === '/auth/logout' || path.startsWith('/auth/refresh?')) {
    try {
      const role = sessionStorage.getItem(portalRoleHintKey);
      if (role) headers.set('X-One-Portal', role);
    } catch (error) {
      if (!(error instanceof DOMException)) throw error;
    }
  }
  const base = import.meta.env.VITE_SAME_ORIGIN_AUTH === '1' && path.startsWith('/auth/') ? '' : apiBase;
  return fetch(base + '/api' + path, { ...options, headers, credentials: 'include' });
}
function fallbackHttpError(status: number, fallback: string) {
  if (status === 401) return 'Please sign in again to continue.';
  if (status === 403) return 'You do not have permission for this action.';
  if (status === 404) return 'Requested course or resource was not found.';
  if (status === 422) return 'Submitted data or file validation failed.';
  if (status >= 500) return 'Server error while processing your request. Please try again.';
  return fallback;
}
async function check(result: Response) {
  if (!result.ok) {
    const data = await result.json().catch(() => ({}));
    throw new ApiError(result.status, data.error ?? fallbackHttpError(result.status, 'Request failed'));
  }
  return result;
}
async function withSessionLock<T>(request: () => Promise<T>): Promise<T> {
  return navigator.locks ? navigator.locks.request('one-ai-session-refresh', request) : request();
}

async function refreshDetailed(): Promise<RestoreOutcome> {
  const result = await check(await response('/auth/refresh?restore=1', { method: 'POST' }, ''));
  if (result.status === 204) {
    return { session: null, expired: result.headers.get('X-Session-Expired') === '1' };
  }
  const { accessToken: token }: Session = await result.json();
  const profile = await response('/auth/me', {}, token);
  if (profile.status === 401) return { session: null, expired: true };
  const session: Session = { accessToken: token, user: await (await check(profile)).json() };
  // A different tab can sign in as another account while this tab is open.
  // Only an explicit sign-in can change the account already selected in this tab.
  const expected = expectedAccount();
  if (expected && expected !== session.user.id) return { session: null, expired: true };
  installSession(session);
  resetSessionCache(session);
  sessionListeners.forEach(fn => fn(session));
  return { session, expired: false };
}
function refreshSession() {
  if (!refreshing) {
    refreshing = withSessionLock(refreshDetailed)
      .finally(() => { refreshing = undefined; });
  }
  return refreshing;
}
function expireSession() {
  setToken('');
  accessIdentity = '';
  resetSessionCache();
  expiredListeners.forEach(fn => fn());
}
export async function refresh() {
  const { session } = await refreshSession();
  if (!session && accessToken) expireSession();
  return session;
}
export async function renewSessionIfNeeded() {
  if (accessToken && accessTokenExpiresAt && accessTokenExpiresAt - Date.now() > 90_000) return;
  await refresh();
}
export function restoreSession(force = false): Promise<RestoreOutcome> {
  if (force) bootstrapPromise = undefined;
  if (!bootstrapPromise) {
    bootstrapPromise = refreshSession().catch(err => {
      bootstrapPromise = undefined;
      throw err;
    });
  }
  return bootstrapPromise;
}
export async function authenticatedResponse(path: string, options?: RequestInit) {
  if (!path.startsWith('/auth/') || path === '/auth/me') {
    if (!accessToken || !accessTokenExpiresAt || accessTokenExpiresAt - Date.now() <= 15_000) {
      await refresh().catch(() => {});
    }
  }
  const sentToken = accessToken;
  const sentIdentity = accessIdentity;
  const changesCookie = ['/auth/login', '/auth/register', '/auth/logout'].includes(path);
  let result = await (changesCookie ? withSessionLock(() => response(path, options)) : response(path, options));
  if (result.status === 401 && (!path.startsWith('/auth/') || path === '/auth/me')) {
    if (sentToken === accessToken && !await refresh()) {
      throw new ApiError(401, 'Please sign in again');
    }
    if (accessToken && sentIdentity === accessIdentity) result = await response(path, options);
  }
  return check(result);
}
export async function api<T>(path: string, options?: RequestInit): Promise<T> {
  const result = await authenticatedResponse(path, options);
  return result.status === 204 ? undefined as T : result.json();
}
export const send = <T,>(path: string, method: string, data?: unknown) =>
  api<T>(path, { method, body: data instanceof FormData ? data : data === undefined ? undefined : JSON.stringify(data) });

export async function authenticatedBlob(path: string, options?: RequestInit): Promise<Blob> {
  return (await authenticatedResponse(path, options)).blob();
}

export async function uploadWithProgress<T>(path: string, data: FormData, onProgress?: (percent: number) => void, retried = false): Promise<T> {
  if (!retried) {
    await renewSessionIfNeeded().catch(() => {});
  }
  if (!accessToken) {
    throw new ApiError(401, 'Please sign in again');
  }
  return new Promise((resolve, reject) => {
    const sentToken = accessToken;
    const sentIdentity = accessIdentity;
    const xhr = new XMLHttpRequest();
    xhr.open('POST', apiBase + '/api' + path);
    xhr.withCredentials = true;
    if (accessToken) xhr.setRequestHeader('Authorization', 'Bearer ' + accessToken);
    xhr.upload.onprogress = event => {
      if (event.lengthComputable && onProgress) {
        onProgress(Math.min(100, Math.round((event.loaded / event.total) * 100)));
      }
    };
    xhr.onload = async () => {
      if (xhr.status === 401 && !retried) {
        try {
          const refreshed = sentToken === accessToken ? await refresh() : accessToken;
          if (refreshed && sentIdentity === accessIdentity) {
            resolve(await uploadWithProgress<T>(path, data, onProgress, true));
            return;
          }
          reject(new ApiError(401, 'Please sign in again'));
          return;
        } catch (error) {
          reject(error);
          return;
        }
      }
      if (xhr.status >= 200 && xhr.status < 300) {
        if (onProgress) onProgress(100);
        try {
          resolve(xhr.status === 204 ? undefined as T : JSON.parse(xhr.responseText) as T);
        } catch {
          resolve(undefined as T);
        }
        return;
      }
      try {
        const parsed = JSON.parse(xhr.responseText) as { error?: string };
        reject(new ApiError(xhr.status, parsed.error ?? fallbackHttpError(xhr.status, 'Upload failed')));
      } catch {
        reject(new ApiError(xhr.status, fallbackHttpError(xhr.status, 'Upload failed')));
      }
    };
    xhr.onerror = () => reject(new Error('Upload connection failed. Verify your session is active, server storage is configured, and the file size is within limits.'));
    xhr.send(data);
  });
}

export const useData = <T,>(
  path: string,
  enabled = true,
  refetchInterval?: UseQueryOptions<T>['refetchInterval'],
) =>
  useQuery({
    queryKey: [path],
    queryFn: () => api<T>(path),
    retry: (failureCount, error) => isTemporaryError(error) && failureCount < 1,
    enabled,
    refetchInterval,
  });

export async function invalidateCourseQueries(cache: QueryClient, courseId?: string) {
  const keys = [
    ['/courses'],
    ['/learning/courses'],
    ['/learning/available-courses'],
    ['/studio/summary'],
  ];
  if (courseId) keys.push(['/studio/courses/' + courseId + '/resources']);
  await Promise.all([
    ...keys.map(queryKey => cache.invalidateQueries({ queryKey })),
    cache.invalidateQueries(),
  ]);
}

export function useAction() {
  const cache = useQueryClient();
  const [message, setMessage] = useState('');
  const mutation = useMutation({
    mutationFn: ({ path, method, data }: { path: string; method: string; data?: unknown }) => send(path, method, data),
    onSuccess: () => { setMessage('Saved.'); void invalidateCourseQueries(cache); },
    onMutate: () => setMessage(''),
  });
  return { run: mutation.mutate, runAsync: mutation.mutateAsync, pending: mutation.isPending, error: mutation.error?.message, message, reset: () => { setMessage(''); mutation.reset(); } };
}
export async function download(path: string, name: string) {
  const result = await authenticatedResponse(path);
  saveFile(await result.blob(), name);
}
export function saveFile(blob: Blob, name: string) {
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = name;
  link.click();
  window.setTimeout(() => URL.revokeObjectURL(url), 1000);
}
export const formatDate = (date: string | null | undefined) => date ? new Date(date).toLocaleDateString('en-IN', { day: 'numeric', month: 'short', year: 'numeric' }) : 'No deadline';
export const formatBytes = (bytes: number) => bytes < 1024 ? bytes + ' B' : bytes < 1024 * 1024 ? (bytes / 1024).toFixed(1) + ' KB' : (bytes / (1024 * 1024)).toFixed(1) + ' MB';
export const unlockText = (access: AccessState) => access.condition ?? (access.unlockAt ? 'Opens ' + formatDate(access.unlockAt) : 'This week is locked.');
