import { existsSync } from 'node:fs';
import { extname, resolve } from 'node:path';
import express from 'express';
import cookieParser from 'cookie-parser';
import cors from 'cors';
import helmet from 'helmet';
import rateLimit from 'express-rate-limit';
import { Prisma } from '@prisma/client';
import { MulterError } from 'multer';
import { ZodError } from 'zod';
import { auth } from './auth.js';
import { config, db, HttpError, isAllowedOrigin } from './core.js';
import { learning, publicApi } from './learning.js';
import { studio } from './studio.js';
import { assessmentsRouter } from './assessments.js';
import { startAssessmentWorkerLoop, shutdownAssessmentWorker } from './assessment-jobs.js';
import { tutor } from './tutor.js';
import { staff } from './staff.js';

export const app = express();
app.disable('x-powered-by');
app.set('trust proxy', config.TRUST_PROXY);
const corsMiddleware = cors({
  origin: (origin, callback) => callback(null, isAllowedOrigin(origin)),
  credentials: true,
  exposedHeaders: ['X-Session-Expired'],
});
app.use(corsMiddleware);
app.options('*', corsMiddleware);
app.use(helmet({
  crossOriginResourcePolicy: { policy: 'cross-origin' },
  contentSecurityPolicy: {
    directives: {
      defaultSrc: ["'self'"],
      scriptSrc: ["'self'", 'https://www.youtube.com', 'https://s.ytimg.com'],
      frameSrc: ["'self'", 'https://www.youtube-nocookie.com', 'https://www.youtube.com'],
      mediaSrc: ["'self'", 'blob:', 'https:'],
      imgSrc: ["'self'", 'data:', 'blob:', 'https:'],
      workerSrc: ["'self'", 'blob:'],
      connectSrc: ["'self'", 'https:'],
    },
  },
}));
app.use(rateLimit({ windowMs: 60_000, limit: 1500, standardHeaders: 'draft-7', legacyHeaders: false, message: { error: 'Too many requests. Please try again shortly.' } }));
app.use(express.json({ limit: '4mb' }));
app.use(cookieParser());
app.use('/api/auth', auth);
app.use('/api', publicApi);
app.use('/api/learning', learning);
app.use('/api/studio', studio);
app.use('/api/studio', assessmentsRouter);
app.use('/api/tutor', tutor);
app.use('/api/staff', staff);
app.use('/api', (_req, res) => res.status(404).json({ error: 'Endpoint unavailable' }));

const distWeb = resolve('dist-web');
const distIndex = resolve(distWeb, 'index.html');
if (existsSync(distIndex)) {
  app.use(express.static(distWeb, { index: false }));
  app.get('*', (req, res, next) => {
    if (req.path === '/api' || req.path.startsWith('/api/') || extname(req.path)) {
      next();
      return;
    }
    if (!req.accepts('html')) {
      next();
      return;
    }
    res.sendFile(distIndex);
  });
}
app.use((_req, res) => res.status(404).json({ error: 'Endpoint unavailable' }));
const handleError: express.ErrorRequestHandler = (error, req, res, next) => {
  if (res.headersSent) { next(error); return; }
  const origin = req.headers.origin;
  if (origin && isAllowedOrigin(origin)) {
    res.setHeader('Access-Control-Allow-Origin', origin);
    res.setHeader('Access-Control-Allow-Credentials', 'true');
  }
  const role = (res.locals?.user as { roleName?: string } | undefined)?.roleName ?? 'ANON';
  const logFailure = (status: number, category: string) => {
    if (process.env.NODE_ENV === 'test') return;
    console.error(JSON.stringify({
      event: 'api_error',
      method: req.method,
      path: req.path.replace(/^(\/api\/studio\/(?:view|download)\/)[^/]+/, '$1[redacted]'),
      status,
      category,
      role,
    }));
  };
  if (error instanceof HttpError) {
    if (error.status >= 500 || error.status === 403 || error.status === 422) logFailure(error.status, 'http_error');
    res.status(error.status).json({ error: error.message });
    return;
  }
  if (error instanceof ZodError) {
    res.status(400).json({ error: error.issues.map(issue => issue.path.join('.') + ' ' + issue.message).join('; ') });
    return;
  }
  if (error instanceof MulterError) {
    const msg = error.code === 'LIMIT_FILE_SIZE' ? 'Uploaded file exceeds the allowed size limit.' : error.message;
    logFailure(422, 'upload_limit');
    res.status(422).json({ error: msg });
    return;
  }
  if (error instanceof Prisma.PrismaClientKnownRequestError) {
    if (['P2002', 'P2003'].includes(error.code)) { res.status(409).json({ error: 'This record conflicts with existing data' }); return; }
    if (error.code === 'P2025') { res.status(404).json({ error: 'Record unavailable' }); return; }
  }
  if (error.status === 400 || error.status === 413) { res.status(error.status).json({ error: 'Invalid request body' }); return; }
  logFailure(500, error instanceof Error ? error.name : 'UnknownError');
  res.status(500).json({ error: 'Unexpected server error' });
};
app.use(handleError);

if (process.env.NODE_ENV !== 'test') {
  const server = app.listen(config.PORT, () => {
    console.log('One AI API listening on port ' + config.PORT);
    startAssessmentWorkerLoop();
  });
  const shutdown = () => {
    void shutdownAssessmentWorker().finally(() => {
      server.close(() => { void db.$disconnect().finally(() => process.exit(0)); });
    });
  };
  process.on('SIGTERM', shutdown);
  process.on('SIGINT', shutdown);
}
