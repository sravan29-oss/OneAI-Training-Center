import { randomUUID } from 'node:crypto';
import { mkdir, readFile, unlink, writeFile } from 'node:fs/promises';
import { extname, resolve } from 'node:path';
import { DeleteObjectCommand, GetObjectCommand, PutObjectCommand, S3Client } from '@aws-sdk/client-s3';
import { getSignedUrl } from '@aws-sdk/s3-request-presigner';
import JSZip from 'jszip';
import { ensure } from './core.js';

const bucket = process.env.TEACHING_S3_BUCKET;
const s3 = bucket
  ? new S3Client({
      region: process.env.AWS_REGION || 'us-east-1',
      endpoint: process.env.TEACHING_S3_ENDPOINT || undefined,
      forcePathStyle: !!process.env.TEACHING_S3_ENDPOINT,
    })
  : null;
const explicitLocalDir = Boolean(process.env.TEACHING_FILE_DIR?.trim());
const root = resolve(process.env.TEACHING_FILE_DIR || '.private-materials');

export const storageConfiguredMode = () => (s3 && bucket ? 's3' : explicitLocalDir ? 'local-persistent' : 'local-private');

export function localObject(key: string) {
  ensure(/^[a-f0-9-]{36}$/.test(key), 404, 'File unavailable');
  return resolve(root, key);
}

const mime: Record<string, string> = {
  pdf: 'application/pdf',
  png: 'image/png',
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  webp: 'image/webp',
  mp4: 'video/mp4',
  webm: 'video/webm',
  txt: 'text/plain',
  md: 'text/plain',
  csv: 'text/csv',
  doc: 'application/msword',
  ppt: 'application/vnd.ms-powerpoint',
  docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  pptx: 'application/vnd.openxmlformats-officedocument.presentationml.presentation',
};

function stripXmlText(xml: string) {
  return xml
    .replace(/<\/w:p>|<\/a:p>/g, '\n')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/[ \t]+/g, ' ')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

export async function extractPdfText(buffer: Buffer, first = 40) {
  if (buffer.length > 12 * 1024 * 1024) return '';
  const { PDFParse } = await import('pdf-parse');
  const reader = new PDFParse({ data: new Uint8Array(buffer), isEvalSupported: false });
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const parsed = await Promise.race([
      reader.getText({ first }),
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new Error('PDF text extraction timeout')), 12_000);
      }),
    ]);
    return parsed.text;
  } catch (err) {
    if ((err as Error).message === 'PDF text extraction timeout') return '';
    throw err;
  } finally {
    if (timer) clearTimeout(timer);
    await reader.destroy().catch(() => {});
  }
}

export async function inspectFile(name: string, buffer: Buffer, allowedExts?: string[], extract = true) {
  const ext = extname(name).slice(1).toLowerCase();
  ensure(!allowedExts || allowedExts.includes(ext), 400, 'File format .' + (ext || 'unknown') + ' is not allowed here.');
  const magic = (hex: string) => buffer.subarray(0, hex.length / 2).equals(Buffer.from(hex, 'hex'));
  let valid = false;
  if (ext === 'pdf') valid = magic('255044462d');
  if (ext === 'png') valid = magic('89504e470d0a1a0a');
  if (ext === 'jpg' || ext === 'jpeg') valid = magic('ffd8ff');
  if (ext === 'webp') valid = buffer.toString('ascii', 0, 4) === 'RIFF' && buffer.toString('ascii', 8, 12) === 'WEBP';
  if (ext === 'mp4') valid = buffer.toString('ascii', 4, 8) === 'ftyp';
  if (ext === 'webm') valid = magic('1a45dfa3');
  if (ext === 'doc' || ext === 'ppt') valid = magic('d0cf11e0a1b11ae1');

  let archive: JSZip | null = null;
  if (ext === 'docx' || ext === 'pptx') {
    archive = await JSZip.loadAsync(buffer).catch(() => null);
    valid =
      !!archive?.file(ext === 'docx' ? 'word/document.xml' : 'ppt/presentation.xml') &&
      !!archive.file('[Content_Types].xml') &&
      !Object.keys(archive.files).some(k => /vbaProject|embeddings\//i.test(k));
  }

  let extracted = '';
  if (ext === 'md' || ext === 'txt' || ext === 'csv') {
    try {
      extracted = new TextDecoder('utf-8', { fatal: true }).decode(buffer);
      valid = !/[\x00-\x08\x0e-\x1f]/.test(extracted);
    } catch {}
  }

  ensure(valid && buffer.length > 0, 400, 'Unsupported file or the contents do not match its extension.');

  if (process.env.TEACHING_SCAN_URL) {
    const response = await fetch(process.env.TEACHING_SCAN_URL, {
      method: 'POST',
      body: new Uint8Array(buffer),
      signal: AbortSignal.timeout(30000),
    });
    const scanBody = (await response.json().catch(() => null)) as { clean?: boolean } | null;
    ensure(response.ok && scanBody?.clean === true, 422, 'The file did not pass scanning.');
  }

  if (extract && ext === 'pdf') {
    try {
      extracted = await extractPdfText(buffer);
    } catch {
      ensure(false, 400, 'Upload a readable, unencrypted PDF.');
    }
  } else if (extract && ext === 'docx' && archive) {
    const docXml = await archive.file('word/document.xml')?.async('string').catch(() => '');
    if (docXml) extracted = stripXmlText(docXml);
  } else if (extract && ext === 'pptx' && archive) {
    const slideNames = Object.keys(archive.files)
      .map(k => ({ k, match: k.match(/^ppt\/slides\/slide(\d+)\.xml$/i) }))
      .filter((item): item is { k: string; match: RegExpMatchArray } => item.match !== null)
      .sort((a, b) => Number(a.match[1]) - Number(b.match[1]))
      .map(item => item.k);
    const parts: string[] = [];
    for (const sName of slideNames.slice(0, 60)) {
      const xml = await archive.file(sName)?.async('string').catch(() => '');
      if (xml) parts.push(stripXmlText(xml));
    }
    extracted = parts.filter(Boolean).join('\n\n');
  }

  const safeName = name.replace(/[^\p{L}\p{N} ._-]/gu, '_').replace(/^\.+/, '_').slice(-140) || ('resource.' + ext);
  return {
    name: safeName,
    mime: mime[ext],
    bytes: buffer.length,
    extracted: extracted.slice(0, 200000),
  };
}

export async function storeFile(bytes: Buffer, contentType: string) {
  const key = randomUUID();
  if (s3 && bucket) {
    await s3.send(new PutObjectCommand({ Bucket: bucket, Key: key, Body: bytes, ContentType: contentType }));
  } else {
    ensure(
      process.env.NODE_ENV !== 'production' || explicitLocalDir,
      503,
      'Configure TEACHING_S3_BUCKET or persistent TEACHING_FILE_DIR for production uploads.',
    );
    await mkdir(root, { recursive: true });
    await writeFile(localObject(key), bytes, { flag: 'wx' });
  }
  return key;
}

export async function readStoredFile(key: string): Promise<Buffer | null> {
  if (s3 && bucket) {
    const out = await s3.send(new GetObjectCommand({ Bucket: bucket, Key: key })).catch(() => null);
    if (!out?.Body) return null;
    const arr = await out.Body.transformToByteArray();
    return Buffer.from(arr);
  }
  return readFile(localObject(key)).catch(() => null);
}

export async function removeFile(key: string) {
  if (s3 && bucket) {
    await s3.send(new DeleteObjectCommand({ Bucket: bucket, Key: key }));
  } else {
    await unlink(localObject(key)).catch((e: NodeJS.ErrnoException) => {
      if (e.code !== 'ENOENT') throw e;
    });
  }
}

export async function signedObject(key: string, disposition: string, contentType: string) {
  return s3 && bucket
    ? getSignedUrl(
        s3,
        new GetObjectCommand({
          Bucket: bucket,
          Key: key,
          ResponseContentDisposition: disposition,
          ResponseContentType: contentType,
        }),
        { expiresIn: 90 },
      )
    : null;
}
