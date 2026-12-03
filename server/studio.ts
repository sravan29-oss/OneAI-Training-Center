import { Router } from 'express';
import { Prisma } from '@prisma/client';
import { dayMaterialSchema } from '../shared/day-learning.js';
import multer from 'multer';
import jwt from 'jsonwebtoken';
import { z } from 'zod';
import { actor, audit, config, courseScope, db, ensure, id, label, numeric, roles, route, serializable, studentScope, verifyLogin, type Identity } from './core.js';
import { accessibleLesson, studentCourses } from './course-access.js';
import { assessSectionReadiness, legacyContentToSections, isReadingSection, sectionCategory, sectionsSchema, videoSource, type Section } from '../shared/studio.js';
import { finishPath, pathState } from './studio-access.js';
import { inspectFile, localObject, readStoredFile, removeFile, signedObject, storageConfiguredMode, storeFile } from './teaching-storage.js';
import { syncNormalizedSections } from './studio-sync.js';
import { triggerAutoAssessmentForTextLesson, triggerAutoAssessmentForUploadedFile } from './assessments.js';
import { enqueueDayLearning, enqueueLessonAssessmentJob, ensureLessonAssessmentEnqueued } from './assessment-jobs.js';
import { sha256Hex } from './content-extractor.js';
import { dayLearningStaff } from './day-learning-staff.js';
import { planCourseMaterialGeneration } from './course-material-generation.js';

function logAssessmentTriggerError(context: string, err: unknown) {
  if (process.env.NODE_ENV === 'test') return null;
  console.error(JSON.stringify({
    event: 'auto_assessment_trigger_error',
    context,
    error: err instanceof Error ? err.message : 'unknown',
  }));
  return null;
}

export const studio = Router();
const staff = roles('FACULTY', 'ADMIN');
const student = roles('STUDENT');
const admin = roles('ADMIN');

const fileMeta = {
  id: true,
  name: true,
  title: true,
  description: true,
  language: true,
  published: true,
  downloadable: true,
  position: true,
  mime: true,
  bytes: true,
  createdAt: true,
  updatedAt: true,
} as const;

const maxUploadMb = Math.max(10, Math.min(200, Number(process.env.MAX_UPLOAD_MB) || 64));
const upload = multer({ storage: multer.memoryStorage(), limits: { files: 1, fields: 10, fileSize: maxUploadMb * 1024 * 1024 } });
const thumbUpload = multer({ storage: multer.memoryStorage(), limits: { files: 1, fields: 5, fileSize: 5 * 1024 * 1024 } });

const fileDisposition = (name: string, download: boolean) =>
  (download ? 'attachment' : 'inline') + "; filename*=UTF-8''" + encodeURIComponent(name);

async function allowedFile(user: Identity, fileId: string, download: boolean) {
  const file = await db.teachingFile.findUnique({ where: { id: fileId } });
  ensure(file, 404, 'File unavailable');
  await accessibleLesson(user, file.lessonId);
  if (user.roleName === 'STUDENT') {
    ensure(file.published, 403, 'This resource is currently unpublished.');
    ensure(!download || file.downloadable, 403, 'Download is disabled for this resource.');
    const state = await pathState(user.id, file.lessonId);
    if (state.managed) {
      const referenced = state.steps.flatMap(s => s.files.map(f => ({ step: s, f })));
      if (referenced.some(item => item.f.fileId === fileId)) {
        ensure(
          referenced.some(item => !item.step.locked && item.f.fileId === fileId && item.f.visible && (!download || item.f.download)),
          403,
          'Resource unavailable.',
        );
      } else {
        // Standalone published file on a managed lesson requires at least the lesson to be unlocked
        ensure(file.published && (!download || file.downloadable), 403, 'Resource unavailable.');
      }
    }
  }
  return file;
}

function thumbnailMime(bytes: Buffer) {
  if (bytes.subarray(0, 8).equals(Buffer.from('89504e470d0a1a0a', 'hex'))) return 'image/png';
  if (bytes.subarray(0, 3).equals(Buffer.from('ffd8ff', 'hex'))) return 'image/jpeg';
  if (bytes.toString('ascii', 0, 4) === 'RIFF' && bytes.toString('ascii', 8, 12) === 'WEBP') return 'image/webp';
  return null;
}

async function thumbnailBytes(courseId: string, includeDraft = false) {
  const course = await db.course.findUnique({ where: { id: id.parse(courseId) }, select: { published: true, archived: true, isSystemSeed: true, publicVisible: true, createdById: true, thumbnailFileKey: true } });
  ensure(course?.thumbnailFileKey && !course.isSystemSeed && (includeDraft || (course.published && !course.archived && course.publicVisible && course.createdById)), 404, 'Thumbnail unavailable');
  const bytes = await readStoredFile(course.thumbnailFileKey);
  ensure(bytes, 404, 'Thumbnail unavailable');
  const mime = thumbnailMime(bytes);
  ensure(mime, 404, 'Thumbnail unavailable');
  return { bytes, mime };
}

studio.get('/courses/:id/thumbnail', route(async (req, res) => {
  const { bytes, mime } = await thumbnailBytes(req.params.id);
  res.set({ 'Content-Type': mime, 'Cache-Control': 'public, max-age=300' }).send(bytes);
}));

studio.get('/view/:token', route(async (req, res) => {
  let claims;
  try {
    claims = z.object({ sub: id, file: id, download: z.boolean() }).parse(
      jwt.verify(req.params.token, config.JWT_SECRET, { audience: 'teaching-file', algorithms: ['HS256'] }),
    );
  } catch {
    ensure(false, 403, 'File link expired. Reopen the resource.');
  }
  const user = await db.user.findUnique({ where: { id: claims.sub } });
  ensure(user?.active, 403, 'Account unavailable');
  const file = await allowedFile(user, claims.file, claims.download);
  await db.resourceAccess.create({
    data: { userId: user.id, teachingFileId: file.id, action: claims.download ? 'DOWNLOAD' : 'VIEW' },
  }).catch(() => {});

  const url = await signedObject(file.objectKey, fileDisposition(file.name, claims.download), file.mime);
  if (url) {
    res.redirect(302, url);
    return;
  }
  res.set({
    'Content-Type': file.mime,
    'Content-Disposition': fileDisposition(file.name, claims.download),
    'Cache-Control': 'private, no-store',
    'Content-Security-Policy': "default-src 'none'; frame-ancestors 'self' " + new URL(config.WEB_ORIGIN).origin,
  });
  res.removeHeader('X-Frame-Options');
  res.sendFile(localObject(file.objectKey), { dotfiles:'allow' });
}));

studio.get('/resources/view/:token', route(async (req, res) => {
  let claims;
  try {
    claims = z.object({ sub: id, resource: id, download: z.boolean() }).parse(
      jwt.verify(req.params.token, config.JWT_SECRET, { audience: 'course-resource', algorithms: ['HS256'] }),
    );
  } catch {
    ensure(false, 403, 'Resource link expired. Reopen the resource.');
  }
  const user = await db.user.findUnique({ where: { id: claims.sub } });
  ensure(user?.active, 403, 'Account unavailable');
  const resource = await db.courseResource.findFirst({
    where: { id: claims.resource, course: courseScope(user), ...(user.roleName === 'STUDENT' ? { published: true } : {}) },
  });
  ensure(resource?.objectKey, 404, 'Resource file unavailable');
  if (user.roleName === 'STUDENT') {
    if (resource.lessonId) await accessibleLesson(user, resource.lessonId);
    ensure(!claims.download || resource.downloadable, 403, 'Download is disabled for this resource.');
  }
  const disp = fileDisposition(resource.fileName || resource.title, claims.download);
  const url = await signedObject(resource.objectKey, disp, resource.mime || 'application/octet-stream');
  if (url) {
    res.redirect(302, url);
    return;
  }
  res.set({
    'Content-Type': resource.mime || 'application/octet-stream',
    'Content-Disposition': disp,
    'Cache-Control': 'private, no-store',
    'Content-Security-Policy': "default-src 'none'; frame-ancestors 'self' " + new URL(config.WEB_ORIGIN).origin,
  });
  res.removeHeader('X-Frame-Options');
  res.sendFile(localObject(resource.objectKey), { dotfiles: 'allow' });
}));

studio.use(verifyLogin);
studio.use(dayLearningStaff);

studio.get('/courses/:id/thumbnail/preview', route(async (req, res) => {
  const user = actor(res);
  const course = await db.course.findFirst({ where: { id: id.parse(req.params.id), ...courseScope(user) }, select: { id: true } });
  ensure(course, 404, 'Course unavailable');
  const { bytes, mime } = await thumbnailBytes(course.id, true);
  res.set({ 'Content-Type': mime, 'Cache-Control': 'private, no-store' }).send(bytes);
}));

studio.post('/courses/:id/thumbnail', admin, thumbUpload.single('file'), route(async (req, res) => {
  ensure(req.file, 400, 'Select an image file.');
  const course = await db.course.findUnique({ where: { id: id.parse(req.params.id) } });
  ensure(course, 404, 'Course unavailable');
  ensure(!course.isSystemSeed, 403, 'Legacy seeded courses cannot be modified.');
  const meta = await inspectFile(req.file.originalname, req.file.buffer, ['png', 'jpg', 'jpeg', 'webp']);
  const key = await storeFile(req.file.buffer, meta.mime);
  try {
    const updated = await db.$transaction(async tx => {
      const saved = await tx.course.update({
        where: { id: course.id },
        data: { thumbnailFileKey: key, thumbnail: '/api/studio/courses/' + course.id + '/thumbnail?v=' + Date.now() },
      });
      await audit(tx, actor(res), 'course.thumbnail_upload', course.id);
      return saved;
    });
    if (course.thumbnailFileKey) await removeFile(course.thumbnailFileKey).catch(() => {});
    res.json({ thumbnail: updated.thumbnail });
  } catch (error) {
    await removeFile(key).catch(() => {});
    throw error;
  }
}));

studio.delete('/courses/:id/thumbnail', admin, route(async (req, res) => {
  const course = await db.course.findUnique({ where: { id: id.parse(req.params.id) } });
  ensure(course && !course.isSystemSeed, 404, 'Course unavailable');
  await db.$transaction(async tx => {
    await tx.course.update({ where: { id: course.id }, data: { thumbnail: '', thumbnailFileKey: null } });
    await audit(tx, actor(res), 'course.thumbnail_remove', course.id);
  });
  if (course.thumbnailFileKey) await removeFile(course.thumbnailFileKey).catch(() => {});
  res.status(204).end();
}));

studio.get('/courses/:id/resources', route(async (req, res) => {
  const user = actor(res);
  const courseId = id.parse(req.params.id);
  const course = await db.course.findFirst({ where: { id: courseId, ...courseScope(user) }, select: { id: true } });
  ensure(course, 404, 'Course unavailable');
  const unlockedLessons = user.roleName === 'STUDENT'
    ? (await studentCourses(user.id, courseId)).flatMap(item => item.modules.flatMap(module =>
      module.lessons.filter(lesson => !lesson.access.locked).map(lesson => lesson.id)))
    : undefined;
  const rows = await db.courseResource.findMany({
    where: { courseId, ...(unlockedLessons ? {
      published: true,
      OR: [{ lessonId: null }, { lessonId: { in: unlockedLessons } }],
    } : {}) },
    include: {
      teachingFile: { select: fileMeta },
      lesson: { select: { id: true, day: true, title: true, module: { select: { position: true, title: true } } } },
      completions: { where: { studentId: user.id }, select: { completedAt: true } },
    },
    orderBy: [{ position: 'asc' }, { createdAt: 'asc' }],
  });
  res.json(rows.map(({ objectKey: _storageKey, extractedText: _text, completions, ...row }) => ({ ...row, completedAt: completions[0]?.completedAt ?? null })));
}));

studio.post('/courses/:id/resources', staff, route(async (req, res) => {
  const user = actor(res);
  const courseId = id.parse(req.params.id);
  const course = await db.course.findFirst({ where: { id: courseId, ...courseScope(user) }, select: { id: true } });
  ensure(course, 404, 'Course unavailable');
  const input = z.object({
    lessonId: id.nullable().optional(),
    teachingFileId: id.nullable().optional(),
    learningDay: numeric(1, 730).nullable().optional(),
    learningModuleId: id.nullable().optional(),
    title: label,
    description: z.string().max(1500).default(''),
    language: z.enum(['English', 'Telugu', 'Both']).default('Both'),
    kind: z.enum(['DOCUMENT', 'VIDEO', 'LINK', 'SLIDES', 'IMAGE']).default('LINK'),
    url: z.string().url().refine(v => v.startsWith('https://')).or(z.literal('')).default(''),
    published: z.boolean().default(true),
    downloadable: z.boolean().default(true),
  }).parse(req.body);
  if (input.kind === 'VIDEO' && input.url) {
    ensure(videoSource(input.url), 400, 'Enter a valid HTTPS YouTube, YouTube playlist, or MP4/WebM video URL.');
  }
  if (input.lessonId) {
    const lesson = await db.lesson.findFirst({ where: { id: input.lessonId, module: { courseId } }, select: { id: true } });
    ensure(lesson, 400, 'Selected lesson does not belong to this course.');
  }
  if (input.teachingFileId) {
    const file = await db.teachingFile.findFirst({
      where: { id: input.teachingFileId, lessonId: input.lessonId ?? undefined, lesson: { module: { courseId } } },
      select: { id: true },
    });
    ensure(file, 400, 'Selected file does not belong to this course and lesson.');
  }
  if (input.learningModuleId) ensure(await db.courseModule.count({ where: { id: input.learningModuleId, courseId } }), 400, 'Selected module does not belong to this course.');
  const count = await db.courseResource.count({ where: { courseId } });
  const created = await db.courseResource.create({
    data: { ...input, courseId, position: count + 1 },
    include: { lesson: { select: { id: true, day: true, title: true, module: { select: { position: true, title: true } } } } },
  });
  let assessmentJob = null;
  if (created.kind === 'VIDEO' && created.url && user.roleName === 'ADMIN') {
    let targetLessonId = created.lessonId;
    if (!targetLessonId) {
      const courseLessons = await db.lesson.findMany({ where: { module: { courseId } }, select: { id: true }, take: 2 });
      if (courseLessons.length === 1) targetLessonId = courseLessons[0].id;
    }
    if (targetLessonId) {
      assessmentJob = await enqueueLessonAssessmentJob({
        lessonId: targetLessonId,
        contentId: created.id,
        sourceKind: 'VIDEO_URL',
        sourceName: created.title,
        sourceHash: sha256Hex(created.url),
        triggeredById: user.id,
      }).catch(err => logAssessmentTriggerError('course_resource_video', err));
    }
  }
  const { objectKey: _key, extractedText: _text, ...resource } = created;
  res.status(201).json({ ...resource, assessmentJob });
}));

studio.post('/courses/:id/resources/upload', staff, upload.single('file'), route(async (req, res) => {
  const user = actor(res);
  const courseId = id.parse(req.params.id);
  const course = await db.course.findFirst({ where: { id: courseId, ...courseScope(user) }, select: { id: true } });
  ensure(course, 404, 'Course unavailable');
  ensure(req.file, 400, 'Select a file to upload.');
  const fields = z.object({
    title: z.string().trim().max(180).optional(),
    description: z.string().max(1500).optional(),
    language: z.enum(['English', 'Telugu', 'Both']).optional(),
    lessonId: id.optional(),
    learningDay: z.coerce.number().int().min(1).max(730).optional(),
    learningModuleId: id.optional(),
    published: z.enum(['true', 'false']).optional(),
    downloadable: z.enum(['true', 'false']).optional(),
  }).parse(req.body ?? {});

  if (fields.lessonId) {
    const lesson = await db.lesson.findFirst({ where: { id: fields.lessonId, module: { courseId } }, select: { id: true } });
    ensure(lesson, 400, 'Selected lesson does not belong to this course.');
  }
  if (fields.learningModuleId) ensure(await db.courseModule.count({ where: { id: fields.learningModuleId, courseId } }), 400, 'Selected module does not belong to this course.');

  const meta = await inspectFile(req.file.originalname, req.file.buffer);
  const key = await storeFile(req.file.buffer, meta.mime);
  const count = await db.courseResource.count({ where: { courseId } });
  const kind = meta.mime.startsWith('image/') ? 'IMAGE' : meta.mime.startsWith('video/') ? 'VIDEO' : meta.mime.includes('presentation') ? 'SLIDES' : 'DOCUMENT';
  const contentDigest = sha256Hex(req.file.buffer);

  try {
    const created = await db.$transaction(async tx => {
      let teachingFileId: string | null = null;
      if (fields.lessonId) {
        const tfCount = await tx.teachingFile.count({ where: { lessonId: fields.lessonId } });
        const tf = await tx.teachingFile.create({
          data: {
            lessonId: fields.lessonId,
            objectKey: key,
            name: meta.name,
            title: fields.title || meta.name,
            description: fields.description ?? '',
            language: fields.language ?? 'Both',
            published: fields.published !== 'false',
            downloadable: fields.downloadable !== 'false',
            position: tfCount + 1,
            mime: meta.mime,
            bytes: meta.bytes,
            extracted: meta.extracted,
            contentDigest,
            uploadedById: user.id,
          },
        });
        teachingFileId = tf.id;
      }
      return tx.courseResource.create({
        data: {
          courseId,
          lessonId: fields.lessonId || null,
          teachingFileId,
          learningDay: fields.learningDay,
          learningModuleId: fields.learningModuleId,
          contentDigest,
          title: fields.title || meta.name,
          description: fields.description ?? '',
          language: fields.language ?? 'Both',
          kind,
          url: '',
          objectKey: teachingFileId ? null : key,
          fileName: meta.name,
          mime: meta.mime,
          bytes: meta.bytes,
          extractedText: teachingFileId ? '' : meta.extracted,
          published: fields.published !== 'false',
          downloadable: fields.downloadable !== 'false',
          position: count + 1,
        },
        include: {
          teachingFile: { select: fileMeta },
          lesson: { select: { id: true, day: true, title: true, module: { select: { position: true, title: true } } } },
        },
      });
    });
    const planned = !created.lessonId ? await planCourseMaterialGeneration(user, courseId, {
      scope: 'COURSE', output: 'BOTH', language: 'auto',
    }, true).catch(err => logAssessmentTriggerError('course_material_upload', err)) : null;
    let targetLessonId = created.lessonId;
    if (!targetLessonId && !planned?.length && user.roleName === 'ADMIN') {
      const courseLessons = await db.lesson.findMany({ where: { module: { courseId }, dayLearningMaterial: { equals: Prisma.DbNull } }, select: { id: true }, take: 2 });
      if (courseLessons.length === 1) targetLessonId = courseLessons[0].id;
    }
    const assessmentJob = targetLessonId
      ? await triggerAutoAssessmentForUploadedFile({
          lessonId: targetLessonId,
          contentId: created.teachingFileId || created.id,
          sourceKind: created.teachingFileId ? 'FILE' : 'COURSE_RESOURCE',
          sourceName: created.title || meta.name,
          fileBuffer: req.file.buffer,
          actorId: user.id,
          actorRole: user.roleName,
        }).catch(err => logAssessmentTriggerError('course_resource_upload', err))
      : null;
    const { objectKey: _key, extractedText: _text, ...resource } = created;
    res.status(201).json({ ...resource, assessmentJob, materialGeneration: planned ?? [] });
  } catch (error) {
    await removeFile(key).catch(() => {});
    throw error;
  }
}));

studio.post('/resources/:id/replace', staff, upload.single('file'), route(async (req, res) => {
  const user = actor(res);
  ensure(req.file, 400, 'Select a replacement file.');
  const existing = await db.courseResource.findFirst({ where: { id: id.parse(req.params.id), course: courseScope(user) } });
  ensure(existing, 404, 'Resource unavailable');
  const meta = await inspectFile(req.file.originalname, req.file.buffer);
  const contentDigest = sha256Hex(req.file.buffer);
  const newKey = await storeFile(req.file.buffer, meta.mime);
  const oldKey = existing.objectKey;
  try {
    if (existing.teachingFileId) {
      const tf = await db.teachingFile.findUnique({ where: { id: existing.teachingFileId } });
      await db.teachingFile.update({
        where: { id: existing.teachingFileId },
        data: { name: meta.name, mime: meta.mime, bytes: meta.bytes, extracted: meta.extracted, objectKey: newKey, uploadedById: user.id, contentDigest, pageCount: null },
      });
      if (tf?.objectKey) await removeFile(tf.objectKey).catch(() => {});
    }
    const updated = await db.courseResource.update({
      where: { id: existing.id },
      data: {
        ...(existing.teachingFileId ? {} : { objectKey: newKey }),
        fileName: meta.name,
        mime: meta.mime,
        bytes: meta.bytes,
        contentDigest,
        pageCount: null,
        extractedText: existing.teachingFileId ? '' : meta.extracted,
      },
      include: {
        teachingFile: { select: fileMeta },
        lesson: { select: { id: true, day: true, title: true, module: { select: { position: true, title: true } } } },
      },
    });
    if (oldKey) await removeFile(oldKey).catch(() => {});
    const assessmentJob = updated.lessonId
      ? await triggerAutoAssessmentForUploadedFile({
          lessonId: updated.lessonId,
          contentId: updated.teachingFileId || updated.id,
          sourceKind: updated.teachingFileId ? 'FILE' : 'COURSE_RESOURCE',
          sourceName: updated.title || meta.name,
          fileBuffer: req.file.buffer,
          actorId: user.id,
          actorRole: user.roleName,
        }).catch(err => logAssessmentTriggerError('course_resource_replace', err))
      : null;
    const { objectKey: _key, extractedText: _text, ...resource } = updated;
    res.json({ ...resource, assessmentJob });
  } catch (error) {
    await removeFile(newKey).catch(() => {});
    throw error;
  }
}));

studio.get('/resources/:id/link', route(async (req, res) => {
  const user = actor(res);
  const download = z.enum(['0', '1']).default('0').parse(req.query.download) === '1';
  const resource = await db.courseResource.findFirst({
    where: { id: id.parse(req.params.id), course: courseScope(user), ...(user.roleName === 'STUDENT' ? { published: true } : {}) },
    include: { teachingFile: true },
  });
  ensure(resource, 404, 'Resource unavailable');
  if (user.roleName === 'STUDENT') {
    if (resource.lessonId) await accessibleLesson(user, resource.lessonId);
    ensure(!download || resource.downloadable, 403, 'Download is disabled for this resource.');
  }

  if (resource.teachingFile) {
    const file = await allowedFile(user, resource.teachingFile.id, download);
    const disp = fileDisposition(file.name, download);
    const url = await signedObject(file.objectKey, disp, file.mime);
    const token = jwt.sign({ sub: user.id, file: file.id, download }, config.JWT_SECRET, { audience: 'teaching-file', expiresIn: '10m' });
    res.set('Cache-Control', 'no-store').json({ url: url ?? '/api/studio/view/' + token, mime: file.mime, name: file.name, title: resource.title, downloadable: resource.downloadable });
    return;
  }

  ensure(resource.objectKey, 404, 'No stored file on this resource.');
  const disp = fileDisposition(resource.fileName || resource.title, download);
  const url = await signedObject(resource.objectKey, disp, resource.mime || 'application/octet-stream');
  const token = jwt.sign({ sub: user.id, resource: resource.id, download }, config.JWT_SECRET, { audience: 'course-resource', expiresIn: '10m' });
  res.set('Cache-Control', 'no-store').json({
    url: url ?? '/api/studio/resources/view/' + token,
    mime: resource.mime,
    name: resource.fileName || resource.title,
    title: resource.title,
    downloadable: resource.downloadable,
  });
}));

studio.patch('/resources/:id', staff, route(async (req, res) => {
  const user = actor(res);
  const existing = await db.courseResource.findFirst({ where: { id: id.parse(req.params.id), course: courseScope(user) } });
  ensure(existing, 404, 'Resource unavailable');
  const input = z.object({
    title: label.optional(),
    description: z.string().max(1500).optional(),
    language: z.enum(['English', 'Telugu', 'Both']).optional(),
    published: z.boolean().optional(),
    downloadable: z.boolean().optional(),
    position: numeric(0, 500).optional(),
    learningDay: numeric(1, 730).nullable().optional(),
    learningModuleId: id.nullable().optional(),
    url: z.string().url().refine(v => v.startsWith('https://')).or(z.literal('')).optional(),
  }).parse(req.body);
  if (input.learningModuleId) ensure(await db.courseModule.count({ where: { id: input.learningModuleId, courseId: existing.courseId } }), 400, 'Selected module does not belong to this course.');
  const { objectKey: _key, extractedText: _text, ...resource } = await db.courseResource.update({ where: { id: existing.id }, data: input });
  res.json(resource);
}));

studio.delete('/resources/:id', staff, route(async (req, res) => {
  const user = actor(res);
  const existing = await db.courseResource.findFirst({ where: { id: id.parse(req.params.id), course: courseScope(user) } });
  ensure(existing, 404, 'Resource unavailable');
  await db.courseResource.delete({ where: { id: existing.id } });
  if (existing.objectKey) await removeFile(existing.objectKey).catch(() => {});
  res.status(204).end();
}));

studio.post('/courses/:id/modules/reorder', admin, route(async (req, res) => {
  const courseId = id.parse(req.params.id);
  const { moduleIds } = z.object({ moduleIds: z.array(id).min(1).max(200) }).parse(req.body);
  await serializable(async tx => {
    const existing = await tx.courseModule.findMany({ where: { courseId }, select: { id: true } });
    ensure(existing.length === moduleIds.length && existing.every(m => moduleIds.includes(m.id)), 400, 'Provide every module ID in the course.');
    for (let i = 0; i < moduleIds.length; i++) {
      await tx.courseModule.update({ where: { id: moduleIds[i] }, data: { position: -(i + 1000) } });
    }
    for (let i = 0; i < moduleIds.length; i++) {
      await tx.courseModule.update({ where: { id: moduleIds[i] }, data: { position: i + 1 } });
    }
    await audit(tx, actor(res), 'course.reorder_modules', courseId);
  });
  res.status(204).end();
}));

studio.post('/modules/:id/lessons/reorder', staff, route(async (req, res) => {
  const user = actor(res);
  const moduleId = id.parse(req.params.id);
  const mod = await db.courseModule.findFirst({ where: { id: moduleId, course: courseScope(user) }, select: { id: true } });
  ensure(mod, 404, 'Module unavailable');
  const { items } = z.object({ items: z.array(z.object({ lessonId: id, day: numeric(1, 730) })).min(1).max(200) }).parse(req.body);
  ensure(new Set(items.map(i => i.day)).size === items.length, 400, 'Day numbers in a module must be unique.');
  await serializable(async tx => {
    const existing = await tx.lesson.findMany({ where: { moduleId }, select: { id: true } });
    ensure(existing.length === items.length && existing.every(l => items.some(i => i.lessonId === l.id)), 400, 'Provide every lesson in the module.');
    for (let i = 0; i < items.length; i++) {
      await tx.lesson.update({ where: { id: items[i].lessonId }, data: { day: -(i + 10000) } });
    }
    for (const item of items) {
      await tx.lesson.update({ where: { id: item.lessonId }, data: { day: item.day } });
    }
    await audit(tx, user, 'module.reorder_lessons', moduleId);
  });
  res.status(204).end();
}));

studio.post('/modules/:id/days', staff, route(async (req, res) => {
  const module = await db.courseModule.findFirst({ where: { id: id.parse(req.params.id), course: courseScope(actor(res)) },
    include: { course: { select: { dayLearningPolicy: true } } } });
  ensure(module, 404, 'Module unavailable');
  if (module.course.dayLearningPolicy) {
    const configuredDays = await db.lesson.findMany({
      where: { module: { courseId: module.courseId }, dayLearningMaterial: { not: Prisma.DbNull } },
      select: { dayLearningMaterial: true },
    });
    ensure(configuredDays.every(lesson => dayMaterialSchema.safeParse(lesson.dayLearningMaterial).data?.generationKey),
      409, 'Add days through the day-wise AI course setup.');
  }
  const input = z.object({
    title: label,
    day: z.number().int().min(1).max(730),
    aiGenerated: z.boolean().optional(),
    requiresApproval: z.boolean().optional(),
  }).parse(req.body);
  const created = await db.$transaction(async tx => {
    const lesson = await tx.lesson.create({
      data: {
        title: input.title,
        day: input.day,
        moduleId: module.id,
        managed: true,
        visible: false,
        draftState: 'DRAFT',
        aiGenerated: input.aiGenerated ?? false,
        requiresApproval: input.requiresApproval ?? (input.aiGenerated ?? false),
        content: {},
        draft: [],
        live: [],
      },
    });
    await audit(tx, actor(res), 'lesson.create', lesson.id);
    return lesson;
  });
  res.status(201).json(created);
}));

studio.get('/lessons/:id/prerequisites', staff, route(async (req, res) => {
  const lesson = await accessibleLesson(actor(res), req.params.id);
  const items = await db.lessonPrerequisite.findMany({
    where: { lessonId: lesson.id },
    include: { prerequisiteLesson: { select: { id: true, day: true, title: true } } },
  });
  res.json(items);
}));

studio.put('/lessons/:id/prerequisites', staff, route(async (req, res) => {
  const user = actor(res);
  const lesson = await accessibleLesson(user, req.params.id);
  const items = z.array(z.object({
    prerequisiteLessonId: id,
    requireCompletion: z.boolean().default(true),
    minQuizScore: numeric(0, 100).nullable().optional(),
    requireAssignmentApproval: z.boolean().default(false),
  })).max(20).parse(req.body);
  ensure(!items.some(i => i.prerequisiteLessonId === lesson.id), 400, 'A lesson cannot depend on itself.');
  await serializable(async tx => {
    if (items.length) {
      const validCount = await tx.lesson.count({
        where: { id: { in: items.map(i => i.prerequisiteLessonId) }, module: { courseId: lesson.module.courseId } },
      });
      ensure(validCount === new Set(items.map(i => i.prerequisiteLessonId)).size, 400, 'Prerequisites must belong to this course.');
    }
    await tx.lessonPrerequisite.deleteMany({ where: { lessonId: lesson.id } });
    if (items.length) {
      await tx.lessonPrerequisite.createMany({
        data: items.map(i => ({ ...i, lessonId: lesson.id, minQuizScore: i.minQuizScore ?? null })),
      });
    }
    await audit(tx, user, 'lesson.prerequisites', lesson.id);
  });
  res.status(204).end();
}));

studio.put('/enrollments/:id/lessons/:lessonId/access', staff, route(async (req, res) => {
  const { unlocked, reason = '' } = z.object({ unlocked: z.boolean(), reason: z.string().max(400).optional() }).parse(req.body);
  const user = actor(res);
  await serializable(async tx => {
    const enrollment = await tx.enrollment.findFirst({ where: { id: id.parse(req.params.id), ...studentScope(user) } });
    ensure(enrollment, 404, 'Enrollment unavailable');
    const lesson = await tx.lesson.findFirst({ where: { id: id.parse(req.params.lessonId), module: { courseId: enrollment.courseId } } });
    ensure(lesson, 404, 'Lesson unavailable');
    ensure(!lesson.dayLearningMaterial || !unlocked || reason.trim().length >= 5, 400, 'Provide a reason for unlocking this day.');
    const key = { enrollmentId: enrollment.id, lessonId: lesson.id };
    if (unlocked) {
      await tx.enrollmentLessonOverride.upsert({
        where: { enrollmentId_lessonId: key },
        create: { ...key, unlockedById: user.id, reason },
        update: { unlockedById: user.id, reason },
      });
    } else {
      await tx.enrollmentLessonOverride.deleteMany({ where: key });
    }
    await audit(tx, user, unlocked ? 'enrollment.lesson_unlock' : 'enrollment.lesson_restore', enrollment.id + '/' + lesson.id + (reason ? ': ' + reason : ''));
  });
  res.status(204).end();
}));

studio.get('/lessons/:id/editor', staff, route(async (req, res) => {
  const lesson = await accessibleLesson(actor(res), req.params.id);
  const [files, versions, approvals, quizRows, assignmentRows, prerequisites, courseLessons] = await Promise.all([
    db.teachingFile.findMany({ where: { lessonId: lesson.id }, select: fileMeta, orderBy: [{ position: 'asc' }, { createdAt: 'asc' }] }),
    db.lessonVersion.findMany({ where: { lessonId: lesson.id }, select: { id: true, action: true, actorId: true, createdAt: true }, orderBy: { createdAt: 'desc' }, take: 40 }),
    db.contentApproval.findMany({
      where: { lessonId: lesson.id },
      include: { actor: { select: { name: true, roleName: true } } },
      orderBy: { createdAt: 'desc' },
      take: 25,
    }),
    db.quiz.findMany({ where: { lessonId: lesson.id, archivedAt: null }, select: { id: true, revision: true, _count: { select: { questions: true } } } }),
    db.assignment.findMany({ where: { lessonId: lesson.id }, select: { id: true, title: true, instructions: true, instructionsTe: true } }),
    db.lessonPrerequisite.findMany({ where: { lessonId: lesson.id }, include: { prerequisiteLesson: { select: { id: true, day: true, title: true } } } }),
    db.lesson.findMany({ where: { module: { courseId: lesson.module.courseId }, id: { not: lesson.id } }, select: { id: true, day: true, title: true }, orderBy: { day: 'asc' } }),
  ]);

  let sections: Section[] = [];
  const parsedDraft = sectionsSchema.safeParse(lesson.draft);
  if (parsedDraft.success && parsedDraft.data.length > 0) {
    sections = parsedDraft.data;
  } else if (lesson.content && typeof lesson.content === 'object' && !Array.isArray(lesson.content)) {
    sections = legacyContentToSections(lesson.id, lesson.content, {
      hasQuizzes: quizRows.length > 0,
      hasAssignments: assignmentRows.length > 0,
      assignmentTitle: assignmentRows[0]?.title,
      assignmentEn: assignmentRows[0]?.instructions,
      assignmentTe: assignmentRows[0]?.instructionsTe ?? undefined,
    });
  }

  const questionCount = quizRows.reduce((sum, q) => sum + q._count.questions, 0);
  const readinessInfo = assessSectionReadiness(sections, quizRows.length, assignmentRows.length, files, questionCount || undefined);

  res.json({
    lesson: {
      id: lesson.id,
      day: lesson.day,
      title: lesson.title,
      moduleId: lesson.moduleId,
      courseId: lesson.module.courseId,
      managed: lesson.managed,
      visible: lesson.visible,
      aiGenerated: lesson.aiGenerated,
      requiresApproval: lesson.requiresApproval,
      publishedAt: lesson.publishedAt,
    },
    sections,
    state: lesson.draftState,
    visible: lesson.visible,
    versions,
    approvals,
    files,
    quizzes: quizRows.length,
    assignments: assignmentRows.length,
    prerequisites,
    courseLessons,
    readiness: readinessInfo,
    revision: versions[0]?.id ?? null,
    storageMode: storageConfiguredMode(),
  });
}));

studio.get('/lessons/:id/versions/:version', staff, route(async (req, res) => {
  await accessibleLesson(actor(res), req.params.id);
  const record = await db.lessonVersion.findFirst({ where: { id: id.parse(req.params.version), lessonId: req.params.id } });
  ensure(record, 404, 'Version unavailable');
  res.json(record.sections);
}));

studio.post('/lessons/:id/versions/:version/restore', staff, route(async (req, res) => {
  const user = actor(res);
  const lesson = await accessibleLesson(user, req.params.id);
  const record = await db.lessonVersion.findFirst({ where: { id: id.parse(req.params.version), lessonId: lesson.id } });
  ensure(record, 404, 'Version unavailable');
  const sections = sectionsSchema.parse(record.sections);
  await serializable(async tx => {
    await tx.lesson.update({ where: { id: lesson.id }, data: { draft: sections, draftState: 'DRAFT' } });
    await syncNormalizedSections(tx, lesson.id, sections, false);
    await tx.lessonVersion.create({ data: { actorId: user.id, lessonId: lesson.id, sections, action: 'RESTORE' } });
    await audit(tx, user, 'lesson.restore_version', lesson.id + ':' + record.id);
  });
  res.status(204).end();
}));

studio.put('/lessons/:id/draft', staff, route(async (req, res) => {
  const user = actor(res);
  const lesson = await accessibleLesson(user, req.params.id);
  const input = z.object({
    title: label.optional(),
    day: numeric(1, 730).optional(),
    aiGenerated: z.boolean().optional(),
    requiresApproval: z.boolean().optional(),
    sections: sectionsSchema,
    revision: id.nullable(),
  }).parse(req.body);

  const version = await serializable(async tx => {
    const latest = await tx.lessonVersion.findFirst({ where: { lessonId: lesson.id }, orderBy: { createdAt: 'desc' } });
    ensure((latest?.id ?? null) === input.revision, 409, 'Another editor saved this lesson. Reload before editing.');
    const files = new Set(input.sections.flatMap(s => s.files.map(f => f.fileId)));
    ensure(await tx.teachingFile.count({ where: { lessonId: lesson.id, id: { in: [...files] } } }) === files.size, 400, 'Files must belong to this lesson.');
    await tx.lesson.update({
      where: { id: lesson.id },
      data: {
        ...(input.title !== undefined && { title: input.title }),
        ...(input.day !== undefined && { day: input.day }),
        ...(input.aiGenerated !== undefined && { aiGenerated: input.aiGenerated }),
        ...(input.requiresApproval !== undefined && { requiresApproval: input.requiresApproval }),
        draft: input.sections,
        draftState: 'DRAFT',
      },
    });
    await syncNormalizedSections(tx, lesson.id, input.sections, false);
    return tx.lessonVersion.create({ data: { actorId: user.id, lessonId: lesson.id, sections: input.sections, action: 'DRAFT' } });
  });
  let assessmentJob = await triggerAutoAssessmentForTextLesson({
    lessonId: lesson.id,
    actorId: user.id,
    actorRole: user.roleName,
  }).catch(err => logAssessmentTriggerError('lesson_draft_text', err));
  if (!assessmentJob && user.roleName === 'ADMIN') {
    const videoSec = input.sections.find(s => sectionCategory(s.kind) === 'video' && Boolean(s.url?.trim()));
    if (videoSec?.url) {
      assessmentJob = await enqueueLessonAssessmentJob({
        lessonId: lesson.id,
        contentId: 'section:' + videoSec.id,
        sourceKind: 'VIDEO_URL',
        sourceName: videoSec.title || lesson.title,
        sourceHash: sha256Hex(videoSec.url),
        triggeredById: user.id,
      }).catch(err => logAssessmentTriggerError('lesson_draft_video', err));
    }
  }
  res.json({ revision: version.id, state: 'DRAFT', assessmentJob });
}));

studio.post('/publication', staff, route(async (req, res) => {
  const user = actor(res);
  const { lessonIds, action, notes = '' } = z.object({
    lessonIds: z.array(id).min(1).max(100),
    action: z.enum(['REVIEW', 'APPROVED', 'CHANGES_REQUESTED', 'PUBLISHED', 'UNPUBLISHED']),
    notes: z.string().max(1000).optional(),
  }).parse(req.body);

  ensure(
    ['REVIEW', 'APPROVED', 'CHANGES_REQUESTED'].includes(action) || user.roleName === 'ADMIN',
    403,
    'Administrator approval required to publish or unpublish lessons.',
  );

  await serializable(async tx => {
    for (const lessonId of new Set(lessonIds)) {
      const lesson = await tx.lesson.findFirst({
        where: { id: lessonId, module: { course: courseScope(user) } },
        include: {
          _count: { select: { quizzes: { where: { archivedAt: null } }, assignments: true } },
          files: { select: { id: true, mime: true } },
        },
      });
      ensure(lesson, 404, 'Lesson unavailable');
      ensure(!lesson.dayLearningMaterial, 409, 'Publish this day through the day-wise AI course setup.');

      let sections = sectionsSchema.parse(lesson.draft);
      if (!sections.length && lesson.content && typeof lesson.content === 'object' && !Array.isArray(lesson.content)) {
        sections = legacyContentToSections(lesson.id, lesson.content, {
          hasQuizzes: lesson._count.quizzes > 0,
          hasAssignments: lesson._count.assignments > 0,
        });
      }

      if (action !== 'UNPUBLISHED' && action !== 'CHANGES_REQUESTED') {
        const check = assessSectionReadiness(sections, lesson._count.quizzes, lesson._count.assignments, lesson.files);
        ensure(check.ready, 422, check.issues.join(' '));
        ensure(action !== 'APPROVED' || lesson.draftState === 'REVIEW', 409, 'Submit the saved draft for review first.');
        ensure(action !== 'PUBLISHED' || lesson.draftState === 'APPROVED', 409, 'Approve the current draft before publishing.');
      }

      const nextState = action === 'CHANGES_REQUESTED' ? 'DRAFT' : action;
      const updateData =
        action === 'PUBLISHED'
          ? { draft: sections, live: sections, draftState: 'PUBLISHED', managed: true, visible: true, publishedAt: new Date() }
          : action === 'UNPUBLISHED'
            ? { draftState: 'UNPUBLISHED', visible: false }
            : { draft: sections, draftState: nextState };

      await tx.lesson.update({ where: { id: lessonId }, data: updateData });
      await syncNormalizedSections(tx, lessonId, sections, action === 'PUBLISHED');
      const version = await tx.lessonVersion.create({ data: { actorId: user.id, lessonId, sections, action } });
      await tx.contentApproval.create({
        data: {
          lessonId,
          versionId: version.id,
          actorId: user.id,
          status: action,
          notes,
          aiGenerated: lesson.aiGenerated || sections.some(s => s.aiGenerated),
        },
      });
      await audit(tx, user, 'lesson.' + action.toLowerCase(), lessonId);
    }
  });
  if (action === 'PUBLISHED' && process.env.NODE_ENV !== 'test') {
    for (const lessonId of new Set(lessonIds)) {
      void ensureLessonAssessmentEnqueued(lessonId, user.id).catch(err => logAssessmentTriggerError('lesson_publish', err));
    }
  }
  res.status(204).end();
}));

studio.post('/lessons/:id/files', staff, (req, res, next) => {
  accessibleLesson(actor(res), req.params.id).then(() => next(), next);
}, upload.single('file'), route(async (req, res) => {
  ensure(req.file, 400, 'Select a file.');
  const fields = z.object({
    title: z.string().trim().max(180).optional(),
    description: z.string().max(1500).optional(),
    language: z.enum(['English', 'Telugu', 'Both']).optional(),
    published: z.enum(['true', 'false']).optional(),
    downloadable: z.enum(['true', 'false']).optional(),
    deferGeneration: z.enum(['true', 'false']).optional(),
  }).parse(req.body ?? {});

  const lesson = await accessibleLesson(actor(res), req.params.id);
  const dayFile = Boolean(lesson.dayLearningMaterial);
  const metadata = await inspectFile(req.file.originalname, req.file.buffer, undefined, !dayFile);
  const contentDigest = sha256Hex(req.file.buffer);
  const key = await storeFile(req.file.buffer, metadata.mime);
  const count = await db.teachingFile.count({ where: { lessonId: req.params.id } });
  try {
    const created = await serializable(async tx => {
      if (dayFile) {
        await tx.$queryRaw`SELECT id FROM "Lesson" WHERE id = ${lesson.id} FOR UPDATE`;
        const existing = await tx.teachingFile.findFirst({
          where: { lessonId: lesson.id, contentDigest, published: fields.published !== 'false' }, select: fileMeta,
        });
        if (existing) {
          return { file: existing, duplicate: true };
        }
      }
      const file = await tx.teachingFile.create({ data: {
        ...metadata,
        contentDigest,
        objectKey: key,
        lessonId: req.params.id,
        title: fields.title || metadata.name,
        description: fields.description ?? '',
        language: fields.language ?? 'Both',
        published: fields.published !== 'false',
        downloadable: fields.downloadable !== 'false',
        position: count + 1,
        uploadedById: actor(res).id,
      }, select: fileMeta });
      return { file, duplicate: false };
    });
    if (created.duplicate) await removeFile(key).catch(() => {});
    const user = actor(res);
    const assessmentJob = dayFile && fields.deferGeneration === 'true' ? null : await triggerAutoAssessmentForUploadedFile({
      lessonId: req.params.id,
      contentId: created.file.id,
      sourceKind: 'FILE',
      sourceName: created.file.title || metadata.name,
      fileBuffer: req.file.buffer,
      actorId: user.id,
      actorRole: user.roleName,
    }).catch(err => logAssessmentTriggerError('lesson_file_upload', err));
    res.status(created.duplicate ? 200 : 201).json({ ...created.file, assessmentJob });
  } catch (error) {
    await removeFile(key);
    throw error;
  }
}));

studio.patch('/files/:id', staff, route(async (req, res) => {
  const file = await allowedFile(actor(res), id.parse(req.params.id), false);
  const input = z.object({
    title: label.optional(),
    name: label.optional(),
    description: z.string().max(1500).optional(),
    language: z.enum(['English', 'Telugu', 'Both']).optional(),
    published: z.boolean().optional(),
    downloadable: z.boolean().optional(),
    position: numeric(0, 500).optional(),
  }).parse(req.body);

  const updated = await serializable(async tx => {
    const record = await tx.teachingFile.update({ where: { id: file.id }, data: input, select: fileMeta });
    const lesson = await tx.lesson.findUniqueOrThrow({ where: { id: file.lessonId }, select: { draft: true, live: true } });
    const syncRef = (sections: Section[]) =>
      sections.map(s => ({
        ...s,
        files: s.files.map(f =>
          f.fileId === file.id
            ? {
                ...f,
                ...(input.title !== undefined && { title: input.title }),
                ...(input.description !== undefined && { description: input.description }),
                ...(input.language !== undefined && { language: input.language }),
                ...(input.published !== undefined && { visible: input.published }),
                ...(input.downloadable !== undefined && { download: input.downloadable }),
              }
            : f,
        ),
      }));
    const draft = sectionsSchema.safeParse(lesson.draft);
    const live = sectionsSchema.safeParse(lesson.live);
    await tx.lesson.update({
      where: { id: file.lessonId },
      data: {
        ...(draft.success && draft.data.length ? { draft: syncRef(draft.data) } : {}),
        ...(live.success && live.data.length ? { live: syncRef(live.data) } : {}),
      },
    });
    return record;
  });
  if (input.published !== undefined || input.title !== undefined) {
    await enqueueDayLearning(file.lessonId, actor(res).id).catch(err => logAssessmentTriggerError('day_file_update', err));
  }
  res.json(updated);
}));

studio.post('/files/:id/replace', staff, (req, res, next) => {
  allowedFile(actor(res), req.params.id, false).then(() => next(), next);
}, upload.single('file'), route(async (req, res) => {
  ensure(req.file, 400, 'Select a replacement file.');
  const existing = await allowedFile(actor(res), id.parse(req.params.id), false);
  const lesson = await accessibleLesson(actor(res), existing.lessonId);
  const metadata = await inspectFile(req.file.originalname, req.file.buffer, undefined, !lesson.dayLearningMaterial);
  const contentDigest = sha256Hex(req.file.buffer);
  if (lesson.dayLearningMaterial && existing.contentDigest === contentDigest) {
    const file = await db.teachingFile.findUniqueOrThrow({ where: { id: existing.id }, select: fileMeta });
    const assessmentJob = await enqueueDayLearning(lesson.id, actor(res).id);
    res.json({ ...file, assessmentJob });
    return;
  }
  const newKey = await storeFile(req.file.buffer, metadata.mime);
  try {
    const updated = await db.teachingFile.update({
      where: { id: existing.id },
      data: {
        ...metadata,
        contentDigest,
        pageCount: null,
        objectKey: newKey,
        title: existing.title || metadata.name,
        uploadedById: actor(res).id,
      },
      select: fileMeta,
    });
    await removeFile(existing.objectKey).catch(() => {});
    const assessmentJob = await triggerAutoAssessmentForUploadedFile({
      lessonId: existing.lessonId,
      contentId: updated.id,
      sourceKind: 'FILE',
      sourceName: updated.title || metadata.name,
      fileBuffer: req.file.buffer,
      actorId: actor(res).id,
      actorRole: actor(res).roleName,
    }).catch(err => logAssessmentTriggerError('lesson_file_replace', err));
    res.json({ ...updated, assessmentJob });
  } catch (error) {
    await removeFile(newKey).catch(() => {});
    throw error;
  }
}));

studio.post('/lessons/:id/files/reorder', staff, route(async (req, res) => {
  const lesson = await accessibleLesson(actor(res), req.params.id);
  const { fileIds } = z.object({ fileIds: z.array(id).min(1).max(200) }).parse(req.body);
  await serializable(async tx => {
    const existing = await tx.teachingFile.findMany({ where: { lessonId: lesson.id }, select: { id: true } });
    ensure(existing.length === fileIds.length && existing.every(f => fileIds.includes(f.id)), 400, 'Provide every file ID for this lesson.');
    for (let i = 0; i < fileIds.length; i++) {
      await tx.teachingFile.update({ where: { id: fileIds[i] }, data: { position: i + 1 } });
    }
  });
  res.status(204).end();
}));

studio.delete('/files/:id', staff, route(async (req, res) => {
  const file = await allowedFile(actor(res), id.parse(req.params.id), false);
  const force = req.query.force === '1';
  await serializable(async tx => {
    const lesson = await tx.lesson.findUniqueOrThrow({ where: { id: file.lessonId } });
    const live = sectionsSchema.parse(lesson.live);
    const draft = sectionsSchema.parse(lesson.draft);
    ensure(!live.some(s => s.files.some(f => f.fileId === file.id)), 409, 'Unpublish or remove the file from the published edition first.');
    if (!force) {
      ensure(!draft.some(s => s.files.some(f => f.fileId === file.id)), 409, 'Remove the file from the draft sections first.');
    } else if (draft.some(s => s.files.some(f => f.fileId === file.id))) {
      await tx.lesson.update({
        where: { id: lesson.id },
        data: { draft: draft.map(s => ({ ...s, files: s.files.filter(f => f.fileId !== file.id) })) },
      });
    }
    await tx.teachingFile.delete({ where: { id: file.id } });
  });
  await enqueueDayLearning(file.lessonId, actor(res).id).catch(err => logAssessmentTriggerError('day_file_delete', err));
  await removeFile(file.objectKey);
  res.status(204).end();
}));

studio.get('/files/:id/link', route(async (req, res) => {
  const download = z.enum(['0', '1']).default('0').parse(req.query.download) === '1';
  const file = await allowedFile(actor(res), id.parse(req.params.id), download);
  const disposition = fileDisposition(file.name, download);
  const url = await signedObject(file.objectKey, disposition, file.mime);
  const token = jwt.sign({ sub: actor(res).id, file: file.id, download }, config.JWT_SECRET, { audience: 'teaching-file', expiresIn: '10m' });
  res.set('Cache-Control', 'no-store').json({
    url: url ?? '/api/studio/view/' + token,
    mime: file.mime,
    name: file.name,
    title: file.title || file.name,
    downloadable: file.downloadable,
  });
}));

studio.post('/videos/inspect', staff, route(async (req, res) => {
  const { url } = z.object({ url: z.string().trim().min(1).max(1500) }).parse(req.body);
  const parsed = videoSource(url);
  ensure(parsed, 400, 'Enter a valid HTTPS YouTube, YouTube playlist, or MP4/WebM video URL.');
  if (parsed.type === 'youtube' || parsed.type === 'youtube_playlist') {
    const checkUrl = 'https://www.youtube.com/oembed?format=json&url=' + encodeURIComponent(url);
    const resp = await fetch(checkUrl, { signal: AbortSignal.timeout(6000) }).catch(() => null);
    if (resp && resp.status >= 400 && resp.status < 500) {
      res.json({ ...parsed, status: 'UNAVAILABLE', warning: 'YouTube reported this video may be private, deleted, or restricted.' });
      return;
    }
    const meta = resp?.ok ? (await resp.json().catch(() => null)) as { title?: string; author_name?: string } | null : null;
    res.json({ ...parsed, status: 'READY', title: meta?.title, author: meta?.author_name });
    return;
  }
  res.json({ ...parsed, status: 'READY' });
}));

studio.get('/lessons/:id/path', route(async (req, res) => {
  const user = actor(res);
  const lesson = await accessibleLesson(user, req.params.id);
  const [{ steps, waiting, waitingReason, remainingRequirements, overallProgress, requiredProgress, workspace }, lessonFiles] = await Promise.all([
    pathState(user.id, lesson.id),
    db.teachingFile.findMany({ where: { lessonId: lesson.id }, select: fileMeta, orderBy: [{ position: 'asc' }, { createdAt: 'asc' }] }),
  ]);
  const fileMap = new Map(lessonFiles.map(f => [f.id, f]));

  res.json({
    workspace,
    waiting,
    waitingReason,
    remainingRequirements,
    overallProgress,
    requiredProgress,
    steps: steps.map(s =>
      user.roleName === 'STUDENT' && s.locked
        ? {
            id: s.id,
            kind: s.kind,
            category: s.category,
            title: s.title,
            locked: true,
            reason: s.reason,
            statusDetail: s.statusDetail,
            required: s.required,
            complete: s.complete,
            files: [],
          }
        : {
            ...s,
            files: s.files
              .filter(f => f.visible)
              .map(f => {
                const meta = fileMap.get(f.fileId);
                return {
                  ...f,
                  mime: meta?.mime ?? 'application/octet-stream',
                  bytes: meta?.bytes ?? 0,
                  name: meta?.name ?? f.title,
                  download: f.download && (meta?.downloadable ?? true),
                };
              }),
          },
    ),
  });
}));

studio.put('/lessons/:id/workspace', student, route(async (req, res) => {
  const user = actor(res);
  const input = z.object({
    section: z.string().max(80).optional(),
    note: z.string().max(12000).optional(),
    complete: z.boolean().optional(),
    seconds: z.number().min(0).max(86400).optional(),
  }).parse(req.body);

  const result = await serializable(async tx => {
    const lesson = await accessibleLesson(user, req.params.id, tx);
    const state = await pathState(user.id, lesson.id, tx);
    const step = state.steps.find(s => s.id === input.section);
    if (input.section && lesson.managed) ensure(step && !step.locked, 423, step?.reason || 'Section unavailable');
    if (input.complete) {
      ensure(step, 400, 'Select a valid lesson section.');
      const cat = sectionCategory(step.kind);
      ensure(!['quiz', 'assignment'].includes(cat), 409, 'Complete the assigned activity first.');
      const hasReadingFiles = step.files.some(file => file.visible) && await tx.teachingFile.count({
        where: { lessonId: lesson.id, published: true, id: { in: step.files.filter(file => file.visible).map(file => file.fileId) },
          NOT: [{ mime: { startsWith: 'video/' } }, { mime: { startsWith: 'audio/' } }] },
      }) > 0;
      ensure(!isReadingSection(step.kind, hasReadingFiles), 409, 'Confirm reading in the lesson resource viewer.');
      await tx.sectionProgress.upsert({
        where: { studentId_lessonId_sectionKey: { studentId: user.id, lessonId: lesson.id, sectionKey: step.id } },
        create: { studentId: user.id, lessonId: lesson.id, sectionKey: step.id, completed: true, completedAt: new Date() },
        update: { completed: true, completedAt: new Date() },
      });
      if (cat === 'video') {
        await tx.videoProgress.upsert({
          where: { studentId_lessonId_sectionKey: { studentId: user.id, lessonId: lesson.id, sectionKey: step.id } },
          create: {
            studentId: user.id,
            lessonId: lesson.id,
            sectionKey: step.id,
            watchedSeconds: Math.round(input.seconds ?? 0),
            completed: true,
            confirmedAt: new Date(),
          },
          update: {
            ...(input.seconds !== undefined ? { watchedSeconds: Math.round(input.seconds) } : {}),
            completed: true,
            confirmedAt: new Date(),
          },
        });
      }
    }

    const key = { studentId: user.id, lessonId: lesson.id };
    const seconds = (state.workspace?.seconds ?? {}) as Record<string, number>;
    const changes = {
      visitedAt: new Date(),
      ...(input.note !== undefined ? { note: input.note } : {}),
      ...(input.section !== undefined ? { lastSection: input.section } : {}),
      ...(input.complete && step ? { completed: [...new Set([...(state.workspace?.completed ?? []), step.id])] } : {}),
      ...(input.seconds !== undefined && step && sectionCategory(step.kind) === 'video' ? { seconds: { ...seconds, [step.id]: input.seconds } } : {}),
    };
    await tx.learningWorkspace.upsert({ where: { studentId_lessonId: key }, create: { ...key, ...changes }, update: changes });
    return finishPath(user.id, lesson.id, tx);
  });

  res.json({ waiting: result.waiting, overallProgress: result.overallProgress });
}));

studio.put('/lessons/:id/videos/:sectionId/progress', student, route(async (req, res) => {
  const user = actor(res);
  const lesson = await accessibleLesson(user, req.params.id);
  const sectionId = z.string().uuid().parse(req.params.sectionId);
  const input = z.object({
    watchedSeconds: z.number().min(0).max(86400),
    durationSeconds: z.number().min(0).max(86400).default(0),
    maxPositionSeconds: z.number().min(0).max(86400).default(0),
    confirmed: z.boolean().optional(),
  }).parse(req.body);

  const state = await serializable(async tx => {
    const current = await pathState(user.id, lesson.id, tx);
    const step = current.steps.find(s => s.id === sectionId);
    ensure(step && sectionCategory(step.kind) === 'video', 404, 'Video section unavailable.');
    ensure(!step.locked, 423, step.reason || 'Video section is locked.');

    const existingVp = await tx.videoProgress.findUnique({
      where: { studentId_lessonId_sectionKey: { studentId: user.id, lessonId: lesson.id, sectionKey: sectionId } },
    });
    const nextWatched = Math.max(existingVp?.watchedSeconds ?? 0, Math.round(input.watchedSeconds));
    const nextMaxPos = Math.max(existingVp?.maxPositionSeconds ?? 0, Math.round(input.maxPositionSeconds));
    const completed = input.confirmed === true || (existingVp?.completed ?? false);

    await tx.videoProgress.upsert({
      where: { studentId_lessonId_sectionKey: { studentId: user.id, lessonId: lesson.id, sectionKey: sectionId } },
      create: {
        studentId: user.id,
        lessonId: lesson.id,
        sectionKey: sectionId,
        watchedSeconds: nextWatched,
        durationSeconds: Math.round(input.durationSeconds),
        maxPositionSeconds: nextMaxPos,
        completed,
        confirmedAt: completed ? new Date() : null,
      },
      update: {
        watchedSeconds: nextWatched,
        durationSeconds: Math.max(existingVp?.durationSeconds ?? 0, Math.round(input.durationSeconds)),
        maxPositionSeconds: nextMaxPos,
        ...(input.confirmed === true ? { completed: true, confirmedAt: new Date() } : {}),
      },
    });

    if (input.confirmed === true) {
      await tx.sectionProgress.upsert({
        where: { studentId_lessonId_sectionKey: { studentId: user.id, lessonId: lesson.id, sectionKey: sectionId } },
        create: { studentId: user.id, lessonId: lesson.id, sectionKey: sectionId, completed: true, completedAt: new Date() },
        update: { completed: true, completedAt: new Date() },
      });
    }

    const seconds = (current.workspace?.seconds ?? {}) as Record<string, number>;
    await tx.learningWorkspace.upsert({
      where: { studentId_lessonId: { studentId: user.id, lessonId: lesson.id } },
      create: {
        studentId: user.id,
        lessonId: lesson.id,
        lastSection: sectionId,
        seconds: { [sectionId]: nextWatched },
        completed: input.confirmed === true ? [sectionId] : [],
      },
      update: {
        visitedAt: new Date(),
        lastSection: sectionId,
        seconds: { ...seconds, [sectionId]: nextWatched },
        ...(input.confirmed === true ? { completed: [...new Set([...(current.workspace?.completed ?? []), sectionId])] } : {}),
      },
    });

    return finishPath(user.id, lesson.id, tx);
  });

  if (input.confirmed === true && process.env.NODE_ENV !== 'test') {
    void ensureLessonAssessmentEnqueued(lesson.id).catch(err => logAssessmentTriggerError('video_confirm', err));
  }

  res.json({ waiting: state.waiting, overallProgress: state.overallProgress });
}));

studio.get('/history', student, route(async (_req, res) => {
  const user = actor(res);
  res.json(await db.learningWorkspace.findMany({
    where: { studentId: user.id, lesson: { visible: true, module: { course: courseScope(user) } } },
    orderBy: { visitedAt: 'desc' },
    select: {
      lessonId: true,
      lastSection: true,
      note: true,
      visitedAt: true,
      lesson: { select: { title: true, day: true, module: { select: { position: true, title: true, courseId: true } } } },
    },
    take: 60,
  }));
}));

studio.get('/notes', student, route(async (_req, res) => {
  const user = actor(res);
  res.json(await db.learningWorkspace.findMany({
    where: { studentId: user.id, note: { not: '' }, lesson: { visible: true, module: { course: courseScope(user) } } },
    orderBy: { visitedAt: 'desc' },
    select: {
      lessonId: true,
      note: true,
      visitedAt: true,
      lesson: { select: { title: true, day: true, module: { select: { position: true } } } },
    },
    take: 60,
  }));
}));

studio.get('/summary', staff, route(async (_req, res) => {
  const scope = courseScope(actor(res));
  const rows = await db.lesson.findMany({
    where: { module: { course: scope } },
    orderBy: [{ module: { position: 'asc' } }, { day: 'asc' }],
    select: {
      id: true,
      title: true,
      day: true,
      visible: true,
      draftState: true,
      managed: true,
      aiGenerated: true,
      draft: true,
      live: true,
      module: { select: { id: true, position: true, title: true, courseId: true, course: { select: { title: true } } } },
      files: { select: { id: true, mime: true } },
      _count: { select: { quizzes: true, assignments: true, files: true } },
    },
  });
  const [courses, modules, enrollments, courseResources] = await Promise.all([
    db.course.count({ where: scope }),
    db.courseModule.count({ where: { course: scope } }),
    db.enrollment.findMany({ where: { course: scope, revokedAt: null }, select: { studentId: true }, distinct: ['studentId'] }),
    db.courseResource.findMany({ where: { course: scope }, select: { id: true, kind: true, mime: true, teachingFileId: true } }),
  ]);

  const mappedRows = rows.map(l => {
    const draftParsed = sectionsSchema.safeParse(l.draft);
    const liveParsed = sectionsSchema.safeParse(l.live);
    const draftSections = draftParsed.success ? draftParsed.data : [];
    const liveSections = liveParsed.success ? liveParsed.data : [];
    const activeSections = draftSections.length ? draftSections : liveSections;
    const readyInfo = activeSections.length
      ? assessSectionReadiness(activeSections, l._count.quizzes, l._count.assignments, l.files)
      : { ready: false, issues: ['No structured sections yet.'], checks: [] };

    const pdfCount = l.files.filter(f => f.mime === 'application/pdf').length;
    const videoCount = activeSections.filter(s => sectionCategory(s.kind) === 'video').length;

    return {
      id: l.id,
      title: l.title,
      day: l.day,
      week: l.module.position,
      moduleTitle: l.module.title,
      courseId: l.module.courseId,
      courseTitle: l.module.course.title,
      visible: l.visible,
      managed: l.managed,
      aiGenerated: l.aiGenerated,
      state: l.draftState,
      files: l._count.files,
      pdfs: pdfCount,
      videos: videoCount,
      ready: readyInfo.ready,
      issues: readyInfo.issues,
    };
  });

  const uploadedPdfs = mappedRows.reduce((s, r) => s + r.pdfs, 0);
  const totalFiles = mappedRows.reduce((s, r) => s + r.files, 0);
  const videoLectures = mappedRows.reduce((s, r) => s + r.videos, 0);
  const standaloneResources = courseResources.filter(r => !r.teachingFileId);
  const resourcePdfs = uploadedPdfs + standaloneResources.filter(r => r.mime === 'application/pdf').length;
  const resourceVideos = videoLectures + standaloneResources.filter(r => r.kind === 'VIDEO' || r.mime.startsWith('video/')).length;
  const totalResources = totalFiles + standaloneResources.length;

  res.json({
    courses,
    modules,
    lessons: mappedRows.length,
    draftLessons: mappedRows.filter(r => r.state === 'DRAFT').length,
    reviewLessons: mappedRows.filter(r => r.state === 'REVIEW').length,
    approvedLessons: mappedRows.filter(r => r.state === 'APPROVED').length,
    publishedLessons: mappedRows.filter(r => r.visible).length,
    unpublishedLessons: mappedRows.filter(r => !r.visible).length,
    incompleteLessons: mappedRows.filter(r => !r.ready).length,
    uploadedPdfs,
    totalFiles,
    videoLectures,
    totalResources,
    pdfResources: resourcePdfs,
    videoResources: resourceVideos,
    students: enrollments.length,
    rows: mappedRows,
  });
}));
