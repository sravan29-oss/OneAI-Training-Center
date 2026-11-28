import type { Prisma } from '@prisma/client';
import { sectionCategory, videoSource, type Section } from '../shared/studio.js';

export async function syncNormalizedSections(
  tx: Prisma.TransactionClient,
  lessonId: string,
  sections: Section[],
  isPublished: boolean,
) {
  await tx.lessonSection.deleteMany({ where: { lessonId, isPublished } });
  if (sections.length) {
    await tx.lessonSection.createMany({
      data: sections.map((section, index) => ({
        lessonId,
        sectionKey: section.id,
        kind: section.kind,
        title: section.title,
        position: index + 1,
        enContent: section.en,
        teContent: section.te,
        required: section.required,
        url: section.url,
        durationSeconds: section.duration,
        requiresApproval: section.approval,
        minMarks: Math.round(section.minMarks),
        aiGenerated: section.aiGenerated ?? false,
        isPublished,
      })),
    });
  }

  if (isPublished || sections.length) {
    // Keep VideoLecture synchronized from the active draft/published video sections.
    const existingFiles = await tx.teachingFile.findMany({ where: { lessonId }, select: { id: true, mime: true, name: true, title: true } });
    const fileMap = new Map(existingFiles.map(file => [file.id, file]));
    await tx.videoLecture.deleteMany({ where: { lessonId } });
    const videos: Prisma.VideoLectureCreateManyInput[] = [];
    let pos = 1;
    for (const section of sections) {
      if (sectionCategory(section.kind) !== 'video') continue;
      if (section.url) {
        const parsed = videoSource(section.url);
        videos.push({
          lessonId,
          sectionKey: section.id,
          title: section.title,
          description: section.en || section.te || '',
          sourceType: parsed?.type === 'youtube_playlist' ? 'YOUTUBE_PLAYLIST' : parsed?.type === 'youtube' ? 'YOUTUBE' : 'DIRECT_URL',
          url: section.url,
          embedUrl: parsed?.embedUrl ?? '',
          durationSeconds: section.duration,
          required: section.required,
          published: isPublished,
          status: parsed ? 'READY' : 'UNAVAILABLE',
          position: pos++,
        });
      }
      for (const fileRef of section.files) {
        const file = fileMap.get(fileRef.fileId);
        if (!file || !file.mime.startsWith('video/')) continue;
        videos.push({
          lessonId,
          sectionKey: section.id,
          title: fileRef.title || file.title || file.name,
          description: fileRef.description || '',
          sourceType: 'UPLOADED',
          url: '',
          embedUrl: '',
          teachingFileId: file.id,
          durationSeconds: section.duration,
          required: section.required,
          published: isPublished && fileRef.visible,
          status: 'READY',
          position: pos++,
        });
      }
    }
    if (videos.length) {
      await tx.videoLecture.createMany({ data: videos });
    }
  }
}
