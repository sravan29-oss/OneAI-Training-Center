import { z } from 'zod';
import type { Prisma } from '@prisma/client';
import { dayMaterialSchema } from '../shared/day-learning.js';
import type { DayLearningPolicy, DayMaterial } from '../shared/day-learning.js';
import { countWords, detectLanguageHint, extractMaterialByMime, extractYouTubeTranscript, sha256Hex, type ExtractedContent, type ExtractionBlock } from './content-extractor.js';
import { readStoredFile } from './teaching-storage.js';
import { normalizeEvidenceText } from './assessment-evidence.js';

export const daySourceKind = 'DAY_MATERIALS';
const fileSource = z.object({ kind: z.enum(['FILE', 'RESOURCE']), id: z.string(), title: z.string(), digest: z.string(), mime: z.string() });
const videoSource = z.object({ kind: z.literal('VIDEO'), id: z.string(), title: z.string(), url: z.string(), transcript: z.string() });
export const daySourcesSchema = z.array(z.discriminatedUnion('kind', [fileSource, videoSource])).min(1);
export type DaySources = z.infer<typeof daySourcesSchema>;

const cachedBlocksSchema = z.array(z.object({
  reference: z.string(), text: z.string(), heading: z.string().optional(), page: z.number().int().positive().optional(),
  documentId: z.string(), blockId: z.string(),
})).min(1);

const extractionKey = (source: DaySources[number]) => sha256Hex(JSON.stringify([
  1, source.kind, source.id, source.title, ...(source.kind === 'VIDEO' ? [source.url, source.transcript] : [source.digest, source.mime]),
]));

export async function readDaySourceExtractions(tx: Prisma.TransactionClient, lessonId: string, sources: DaySources) {
  const keys = new Map(sources.map(source => [source.id, extractionKey(source)]));
  const rows = await tx.daySourceExtraction.findMany({ where: { lessonId, sourceId: { in: [...keys.keys()] } } });
  return new Map(rows.flatMap(row => {
    if (row.sourceKey !== keys.get(row.sourceId)) return [];
    const parsed = cachedBlocksSchema.safeParse(row.blocks);
    if (!parsed.success || parsed.data.some(block => block.documentId !== row.sourceId)) return [];
    return [[row.sourceId, { blocks: parsed.data, hasCodeSignals: row.hasCodeSignals }] as const];
  }));
}

export function dayVideoId(url: string) {
  return 'video:' + sha256Hex(url).slice(0, 32);
}

export function daySourceHash(title: string, policy: DayLearningPolicy, material: DayMaterial, sources: DaySources) {
  return sha256Hex(JSON.stringify({ title, policy, material, sources }));
}

export async function selectedDayMaterials(tx: Prisma.TransactionClient, lessonId: string, material: DayMaterial) {
  const selections = material.sources ?? [];
  if (!selections.length) return [];
  const { module } = await tx.lesson.findUniqueOrThrow({ where: { id: lessonId }, select: { module: { select: { courseId: true } } } });
  const [resources, files] = await Promise.all([
    tx.courseResource.findMany({
      where: { courseId: module.courseId, id: { in: selections.filter(source => source.kind === 'RESOURCE').map(source => source.id) } },
      include: { teachingFile: { include: { lesson: { select: { module: { select: { courseId: true } } } } } } },
    }),
    tx.teachingFile.findMany({
      where: { lesson: { module: { courseId: module.courseId } }, id: { in: selections.filter(source => source.kind === 'FILE').map(source => source.id) } },
    }),
  ]);
  return [
    ...resources.filter(resource => !resource.teachingFile || resource.teachingFile.lesson.module.courseId === module.courseId).map(resource => ({
      kind: 'RESOURCE' as const, id: resource.id, name: resource.teachingFile?.name || resource.fileName || resource.title,
      title: resource.title, description: resource.description, mime: resource.teachingFile?.mime || resource.mime,
      objectKey: resource.teachingFile?.objectKey ?? resource.objectKey,
      url: resource.kind === 'VIDEO' && !resource.objectKey && !resource.teachingFile ? resource.url : '',
      contentDigest: resource.teachingFile?.contentDigest ?? resource.contentDigest,
      pageCount: resource.teachingFile?.pageCount ?? resource.pageCount,
      published: resource.published && (resource.teachingFile?.published ?? true),
      downloadable: resource.downloadable && (resource.teachingFile?.downloadable ?? true), bytes: resource.teachingFile?.bytes ?? resource.bytes,
    })),
    ...files.map(file => ({ ...file, kind: 'FILE' as const, url: '' })),
  ].sort((a, b) => a.id.localeCompare(b.id));
}

export async function daySourceSnapshot(tx: Prisma.TransactionClient, lessonId: string, material: unknown): Promise<DaySources> {
  const parsed = dayMaterialSchema.parse(material);
  const { videos } = parsed;
  if (parsed.sources?.length) {
    const files = await selectedDayMaterials(tx, lessonId, parsed);
    const sources = new Map<string, DaySources[number]>();
    for (const file of files) {
      if (file.url && !file.objectKey) {
        if (!sources.has(file.url)) sources.set(file.url, { kind: 'VIDEO', id: file.id, title: file.name, url: file.url, transcript: '' });
      } else if (file.objectKey) {
        const digest = file.contentDigest ?? sha256Hex(file.objectKey);
        if (!sources.has(digest)) sources.set(digest, { kind: file.kind, id: file.id, title: file.name, mime: file.mime, digest });
      }
    }
    return [...sources.values()];
  }
  const files = await tx.teachingFile.findMany({
    where: { lessonId, published: true },
    orderBy: [{ position: 'asc' }, { id: 'asc' }],
    select: { id: true, title: true, name: true, mime: true, contentDigest: true, objectKey: true },
  });
  const uniqueFiles = new Map<string, DaySources[number]>();
  for (const file of files) {
    const digest = file.contentDigest ?? sha256Hex(file.objectKey);
    if (!uniqueFiles.has(digest)) uniqueFiles.set(digest, { kind: 'FILE', id: file.id, title: file.title || file.name, digest, mime: file.mime });
  }
  return [
    ...uniqueFiles.values(),
    ...videos.map((video, index) => ({ kind: 'VIDEO' as const, id: dayVideoId(video.url), title: `Video ${index + 1}`, ...video })),
  ];
}

export async function extractDaySources(
  tx: Prisma.TransactionClient, sources: DaySources, title: string, lessonId: string,
  cached: Awaited<ReturnType<typeof readDaySourceExtractions>>,
  onSource?: (id: string, status: 'EXTRACTING' | 'EXTRACTED' | 'FAILED', error?: string) => Promise<void>,
): Promise<ExtractedContent> {
  const included: ExtractionBlock[][] = [];
  const limitations: string[] = [];
  let awaitingTranscript = false;
  let hasCodeSignals = false;
  for (const source of sources) {
    const prior = cached.get(source.id);
    if (prior) {
      included.push(prior.blocks);
      hasCodeSignals ||= prior.hasCodeSignals;
      await onSource?.(source.id, 'EXTRACTED');
      continue;
    }
    await onSource?.(source.id, 'EXTRACTING');
    let result: ExtractedContent;
    if (source.kind === 'VIDEO') {
      result = source.transcript
        ? await extractMaterialByMime({ name: source.title + '.txt', mime: 'text/plain', buffer: Buffer.from(source.transcript) })
        : await extractYouTubeTranscript(source.url, source.title);
    } else if (source.kind === 'RESOURCE') {
      const row = await tx.courseResource.findUnique({ where: { id: source.id }, include: { teachingFile: true } });
      const objectKey = row?.teachingFile?.objectKey ?? row?.objectKey;
      const digest = row?.teachingFile?.contentDigest ?? row?.contentDigest ?? (objectKey && sha256Hex(objectKey));
      const matches = objectKey && digest === source.digest;
      result = await extractMaterialByMime({
        name: row?.teachingFile?.name || row?.fileName || source.title, mime: source.mime,
        buffer: matches ? await readStoredFile(objectKey) : null,
      });
      if (row && matches && result.ok && result.pageCount) {
        if (row.teachingFile) {
          await tx.teachingFile.updateMany({ where: { id: row.teachingFile.id, objectKey }, data: { pageCount: result.pageCount } });
        } else {
          await tx.courseResource.updateMany({ where: { id: row.id, objectKey }, data: { pageCount: result.pageCount } });
        }
      }
    } else {
      const file = await tx.teachingFile.findUnique({ where: { id: source.id } });
      const currentDigest = file && (file.contentDigest ?? sha256Hex(file.objectKey));
      result = await extractMaterialByMime({
        name: file?.name || source.title,
        mime: source.mime,
        buffer: file && currentDigest === source.digest ? await readStoredFile(file.objectKey) : null,
      });
      if (result.ok && result.pageCount && file && currentDigest === source.digest) {
        await tx.teachingFile.updateMany({ where: { id: file.id, objectKey: file.objectKey }, data: { pageCount: result.pageCount } });
      }
    }
    const readableBlocks = result.blocks.flatMap((block, index) => {
      const text = normalizeEvidenceText(block.text);
      return text && (source.kind === 'VIDEO' || source.mime !== 'application/pdf' || block.page)
        ? [{ ...block, text, documentId: source.id, blockId: sha256Hex(`${source.id}:${index + 1}`).slice(0, 24) }]
        : [];
    });
    if (!result.ok || !readableBlocks.length) {
      await onSource?.(source.id, 'FAILED', result.errorMessage || 'No readable content.');
      limitations.push(source.title + ' — ' + (result.errorMessage || 'No readable source content.'));
      awaitingTranscript ||= Boolean(result.awaitingTranscript);
      continue;
    }
    hasCodeSignals ||= result.hasCodeSignals;
    const sourceLabel = source.id + ' · ' + source.title.slice(0, 100);
    const blocks = readableBlocks.map((block, index) => ({
      ...block,
      reference: `${sourceLabel} · ${block.page ? 'Page ' + block.page : block.reference.slice(0, 100)} [${index + 1}]`,
    }));
    const snapshot = { sourceKey: extractionKey(source), blocks, hasCodeSignals: result.hasCodeSignals };
    await tx.daySourceExtraction.upsert({
      where: { lessonId_sourceId: { lessonId, sourceId: source.id } },
      create: { lessonId, sourceId: source.id, ...snapshot },
      update: snapshot,
    });
    included.push(blocks);
    await onSource?.(source.id, 'EXTRACTED');
  }
  const sourceBudget = Math.floor(36_000 / Math.max(1, included.length));
  const blocks = included.flatMap(sourceBlocks => {
    const chosen = sourceBlocks.slice(0, Math.max(1, Math.floor(60 / included.length)));
    let remaining = sourceBudget;
    return chosen.flatMap((block, index) => {
      const limit = Math.floor(remaining / (chosen.length - index));
      const text = block.text.length <= limit ? block.text : block.text.slice(0, limit).replace(/\S+$/, '').trimEnd();
      remaining -= text.length;
      return text.trim() ? [{ ...block, text }] : [];
    });
  });
  const text = blocks.map(block => block.text).join('\n\n');
  return {
    ok: limitations.length === 0 && Boolean(text.trim()),
    method: 'lesson-structured',
    text,
    wordCount: countWords(text),
    charCount: text.length,
    sourceTitle: title,
    languageHint: detectLanguageHint(text),
    hasCodeSignals,
    limitations,
    awaitingTranscript,
    errorMessage: limitations.join(' ').slice(0, 1200) || 'No readable source content was found.',
    blocks,
    sourceHash: sha256Hex(text),
  };
}
