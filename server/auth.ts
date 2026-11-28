import { Router } from 'express';
import bcrypt from 'bcryptjs';
import rateLimit from 'express-rate-limit';
import { z } from 'zod';
import { actor, clearSession, db, email, ensure, id, isAllowedOrigin, label, newSession, route, serializable, sessionHash, tokenResponse, verifyLogin } from './core.js';

export const auth = Router();
const limit = rateLimit({ windowMs: 15 * 60_000, limit: 25, standardHeaders: 'draft-7', legacyHeaders: false, message: { error: 'Too many sign-in attempts. Try again in 15 minutes.' } });
const trustedOrigin = route((req, res) => {
  ensure(isAllowedOrigin(req.headers.origin), 403, 'Invalid web origin');
  res.status(204).end();
});
auth.use((req, res, next) => {
  res.setHeader('Cache-Control', 'private, no-store');
  if (req.method === 'POST' && req.headers.origin && !isAllowedOrigin(req.headers.origin)) {
    res.status(403).json({ error: 'Invalid web origin' });
  } else next();
});
auth.options('/refresh', trustedOrigin);
auth.post('/register', limit, route(async (req, res) => {
  const input = z.object({ name: label, email, password: z.string().length(8, 'Use exactly 8 characters.'), courseId: id.optional() }).parse(req.body);
  const passwordHash = await bcrypt.hash(input.password, 12);
  const user = await db.$transaction(async tx => {
    let courseId: string | undefined;
    if (input.courseId) {
      const course = await tx.course.findFirst({
        where: { id: input.courseId, published: true, archived: false, enrollmentOpen: true, publicVisible: true, isSystemSeed: false, createdById: { not: null } },
        select: { id: true },
      });
      ensure(course, 400, 'Selected course is unavailable for enrollment.');
      courseId = course.id;
    }
    return tx.user.create({
      data: {
        name: input.name,
        email: input.email,
        passwordHash,
        roleName: 'STUDENT',
        student: { create: courseId ? { enrollments: { create: { courseId } } } : {} },
      },
    });
  });
  const session = newSession(user.id);
  await db.refreshSession.create({ data: session.data });
  tokenResponse(res, user, session.token, 201, req);
}));
const verificationHash = bcrypt.hash('unused-login-verification-value', 12);
auth.post('/login', limit, route(async (req, res) => {
  const input = z.object({ email, password: z.string().min(1).max(200), role: z.enum(['STUDENT', 'FACULTY', 'ADMIN']).optional() }).parse(req.body);
  const user = await db.user.findUnique({ where: { email: input.email } });
  const valid = await bcrypt.compare(input.password, user?.passwordHash ?? await verificationHash);
  ensure(valid && user?.active && (!input.role || user.roleName === input.role), 401, 'Email, password, or portal is incorrect');
  const session = newSession(user.id);
  await db.refreshSession.create({ data: session.data });
  tokenResponse(res, user, session.token, 200, req);
}));
auth.post('/refresh', route(async (req, res) => {
  const tokenHash = sessionHash(req);
  const result = tokenHash ? await serializable(async tx => {
    const record = await tx.refreshSession.findUnique({ where: { tokenHash }, include: { user: true } });
    if (!record || record.expiresAt <= new Date() || !record.user.active) return null;
    await tx.refreshSession.delete({ where: { id: record.id } });
    const session = newSession(record.userId, record.expiresAt);
    await tx.refreshSession.create({ data: session.data });
    return { user: record.user, token: session.token, expiresAt: record.expiresAt };
  }) : null;
  if (!result) {
    if (tokenHash) {
      clearSession(res, req);
      res.setHeader('X-Session-Expired', '1');
    }
    if (req.query.restore === '1') {
      res.status(204).end();
      return;
    }
  }
  ensure(result, 401, 'Please sign in again');
  tokenResponse(res, result.user, result.token, 200, req, result.expiresAt);
}));
auth.post('/logout', route(async (req, res) => {
  await db.refreshSession.deleteMany({ where: { tokenHash: sessionHash(req) } });
  clearSession(res, req);
  res.status(204).end();
}));
auth.get('/me', verifyLogin, route((req, res) => res.json(actor(res))));
auth.patch('/me', verifyLogin, route(async (req, res) => {
  const { name } = z.object({ name: label }).parse(req.body);
  const user = await db.user.update({ where: { id: actor(res).id }, data: { name }, select: { id: true, name: true, email: true, roleName: true } });
  res.json(user);
}));

