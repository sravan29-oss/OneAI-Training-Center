import 'dotenv/config';
import { createHash, randomBytes } from 'node:crypto';
import { Prisma, PrismaClient, RoleName, User } from '@prisma/client';
import { PrismaPg } from '@prisma/adapter-pg';
import type { CookieOptions, Request, RequestHandler, Response } from 'express';
import jwt from 'jsonwebtoken';
import { z } from 'zod';

const rawConfig = z.object({
  DATABASE_URL: z.string().min(1),
  JWT_SECRET: z.string().min(32),
  PORT: z.coerce.number().int().positive().default(4000),
  WEB_ORIGIN: z.string().min(1).default('http://localhost:5173'),
  TRUST_PROXY: z.coerce.number().int().min(0).default(0),
  NODE_ENV: z.string().optional(),
}).parse(process.env);
const parsedOrigins = rawConfig.WEB_ORIGIN.split(',').map(s => s.trim().replace(/\/$/, '')).filter(Boolean);
for (const origin of parsedOrigins) z.string().url().parse(origin);
export const allowedOrigins = new Set(parsedOrigins);
export const config = { ...rawConfig, WEB_ORIGIN: parsedOrigins[0] };
export function isAllowedOrigin(origin: string | undefined) {
  if (!origin) return true;
  const normalized = origin.trim().replace(/\/$/, '');
  if (allowedOrigins.has(normalized)) return true;
  if (config.NODE_ENV !== 'production') {
    try {
      const incoming = new URL(normalized);
      for (const allowed of allowedOrigins) {
        const target = new URL(allowed);
        const bothLocal = ['localhost', '127.0.0.1'].includes(incoming.hostname) && ['localhost', '127.0.0.1'].includes(target.hostname);
        if (bothLocal && incoming.protocol === target.protocol && incoming.port === target.port) return true;
      }
    } catch { return false; }
  }
  return false;
}
export const db = new PrismaClient({ adapter: new PrismaPg({ connectionString: config.DATABASE_URL, connectionTimeoutMillis: 5000 }) });

export class HttpError extends Error {
  constructor(public status: number, message: string) { super(message); }
}
export function ensure(condition: unknown, status: number, message: string): asserts condition {
  if (!condition) throw new HttpError(status, message);
}
export type Identity = Pick<User, 'id' | 'name' | 'email' | 'roleName'>;
export const userFields = { id: true, name: true, email: true, roleName: true, active: true } as const;
export const email = z.string().trim().email().max(254).transform(value => value.toLowerCase());
export const password = z.string().min(12).refine(value => Buffer.byteLength(value) <= 72, 'Password exceeds 72 UTF-8 bytes');
export const label = z.string().trim().min(1).max(180);
export const body = z.string().trim().min(1).max(16000);
export const id = z.string().min(1).max(80);
export const date = z.string().datetime({ offset: true }).transform(value => new Date(value));
export const numeric = (min: number, max: number) => z.number().int().min(min).max(max);
export const actor = (res: Response): Identity => res.locals.user;
export const route = (handler: (req: Request, res: Response) => unknown): RequestHandler =>
  (req, res, next) => { Promise.resolve().then(() => handler(req, res)).catch(next); };

const refreshSessionLifetimeMs = 30 * 24 * 60 * 60 * 1000;
const portalRoles = ['student', 'faculty', 'admin'] as const;
const legacyRefreshCookie = 'one_refresh';
const portalCookie = 'one_portal';
type PortalRole = typeof portalRoles[number];
const refreshCookie = (role: PortalRole) => legacyRefreshCookie + '_' + role;
const parsePortalRole = (value: unknown): PortalRole | undefined =>
  portalRoles.find(role => role === value);

function requestRefreshCookie(req: Request) {
  const hinted = parsePortalRole(req.get('X-One-Portal'));
  const remembered = parsePortalRole(req.cookies?.[portalCookie]);
  const role = hinted ?? remembered;
  if (role) {
    const name = refreshCookie(role);
    return typeof req.cookies?.[name] === 'string' || typeof req.cookies?.[legacyRefreshCookie] !== 'string'
      ? name
      : legacyRefreshCookie;
  }
  const available = portalRoles.filter(candidate => typeof req.cookies?.[refreshCookie(candidate)] === 'string');
  return available.length === 1 ? refreshCookie(available[0]) : legacyRefreshCookie;
}
export function cookieOptions(req?: Request): CookieOptions {
  const forwarded = typeof req?.headers['x-forwarded-proto'] === 'string' && req.headers['x-forwarded-proto'].split(',')[0].trim() === 'https';
  const prodHttps = config.NODE_ENV === 'production' && Array.from(allowedOrigins).some(origin => origin.startsWith('https://'));
  const secure = Boolean(req?.secure || forwarded || prodHttps);
  return { httpOnly: true, sameSite: secure ? 'none' : 'lax', secure, path: '/api/auth' };
}
const hash = (token: string) => createHash('sha256').update(token).digest('hex');

export function tokenResponse(res: Response, user: Identity, token: string, status = 200, req?: Request, expiresAt?: Date) {
  const role = user.roleName.toLowerCase() as PortalRole;
  const options = { ...cookieOptions(req), maxAge: expiresAt ? Math.max(0, expiresAt.getTime() - Date.now()) : refreshSessionLifetimeMs };
  const source = req && requestRefreshCookie(req);
  const remembered = parsePortalRole(req?.cookies?.[portalCookie]);
  res.cookie(refreshCookie(role), token, options);
  if (!expiresAt || !remembered || source === refreshCookie(remembered)) res.cookie(portalCookie, role, options);
  if (expiresAt && source && source !== refreshCookie(role)) res.clearCookie(source, cookieOptions(req));
  const accessToken = jwt.sign({ sub: user.id }, config.JWT_SECRET, { expiresIn: '15m', issuer: 'one-ai', audience: 'one-ai-web', jwtid: randomBytes(16).toString('hex') });
  res.status(status).json({ user: { id: user.id, name: user.name, email: user.email, roleName: user.roleName }, accessToken });
}
export function newSession(userId: string, expiresAt = new Date(Date.now() + refreshSessionLifetimeMs)) {
  const token = randomBytes(48).toString('base64url');
  return { token, data: { userId, tokenHash: hash(token), expiresAt } };
}
async function verifyToken(req: Request) {
  const value = req.headers.authorization?.match(/^Bearer (\S+)$/)?.[1];
  ensure(value, 401, 'Please sign in');
  let subject: string | undefined;
  try {
    const claims = jwt.verify(value, config.JWT_SECRET, { algorithms: ['HS256'], issuer: 'one-ai', audience: 'one-ai-web' });
    if (typeof claims !== 'string') subject = claims.sub;
  } catch { throw new HttpError(401, 'Your session has expired'); }
  ensure(subject, 401, 'Please sign in');
  const user = await db.user.findUnique({ where: { id: subject }, select: userFields });
  ensure(user?.active, 401, 'This account is unavailable');
  return user;
}
export const verifyLogin: RequestHandler = (req, res, next) => {
  verifyToken(req).then(user => { res.locals.user = user; next(); }, next);
};
export const roles = (...allowed: RoleName[]): RequestHandler => (req, res, next) => {
  if (allowed.includes(actor(res).roleName)) next();
  else next(new HttpError(403, 'You do not have permission for this action'));
};
export function sessionHash(req: Request) {
  const token = req.cookies?.[requestRefreshCookie(req)];
  return typeof token === 'string' ? hash(token) : '';
}
export function clearSession(res: Response, req: Request) {
  const name = requestRefreshCookie(req);
  const remembered = parsePortalRole(req.cookies?.[portalCookie]);
  res.clearCookie(name, cookieOptions(req));
  if (!remembered || name === refreshCookie(remembered)) res.clearCookie(portalCookie, cookieOptions(req));
}
export const audit = (tx: Prisma.TransactionClient, user: Identity, action: string, target: string) =>
  tx.auditLog.create({ data: { actorId: user.id, action, target } });

export function courseScope(user: Identity): Prisma.CourseWhereInput {
  if (user.roleName === 'ADMIN') return { isSystemSeed: false };
  if (user.roleName === 'FACULTY') return { faculty: { some: { facultyId: user.id } }, isSystemSeed: false, archived: false };
  return studentCourseScope(user.id);
}
export function studentCourseScope(studentId: string): Prisma.CourseWhereInput {
  const enrollment = { studentId, revokedAt: null };
  return {
    enrollments: { some: enrollment }, published: true, archived: false, isSystemSeed: false, createdById: { not: null },
    OR: [
      { prerequisiteCourseId: null },
      { prerequisiteCourse: { enrollments: { some: { ...enrollment, readingCompletedAt: { not: null } } } } },
    ],
  };
}
export function studentScope(user: Identity): Prisma.EnrollmentWhereInput {
  return user.roleName === 'FACULTY' ? { revokedAt: null, facultyId: user.id, course: courseScope(user) } : { revokedAt: null };
}
export async function canReview(user: Identity, studentId: string, courseId: string) {
  if (user.roleName === 'FACULTY') {
    const enrollment = await db.enrollment.findFirst({ where: { studentId, courseId, ...studentScope(user) }, select: { id: true } });
    ensure(enrollment, 403, 'This student is outside your assigned courses');
  }
}
export async function serializable<T>(operation: (tx: Prisma.TransactionClient) => Promise<T>): Promise<T> {
  for (let attempt = 0; ; attempt++) {
    try { return await db.$transaction(operation, { isolationLevel: 'Serializable' }); }
    catch (error) {
      if (!(error instanceof Prisma.PrismaClientKnownRequestError) || error.code !== 'P2034' || attempt >= 3) throw error;
    }
  }
}

