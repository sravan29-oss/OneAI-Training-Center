import { useState } from 'react';
import { videoSource } from '../shared/studio';
import { formatBytes, type CourseResourceItem } from './api';
import { AuthorizedFilePreview, VideoLecturePlayer, downloadFromSignedLink } from './studio-media';
import { Status } from './ui';

export function CourseResourceList({ items }: { items: CourseResourceItem[] }) {
  return <div className="stack spaced">{items.map(resource => <CourseResourceCard key={resource.id} resource={resource} />)}</div>;
}

function CourseResourceCard({ resource }: { resource: CourseResourceItem }) {
  const [preview, setPreview] = useState(false);
  const [error, setError] = useState('');
  const [downloading, setDownloading] = useState(false);
  const hasFile = Boolean(resource.teachingFileId || resource.fileName);
  const video = videoSource(resource.url);
  const endpoint = '/studio/resources/' + encodeURIComponent(resource.id) + '/link';
  const file = {
    fileId: resource.teachingFileId || resource.id,
    title: resource.title,
    description: resource.description,
    language: resource.language,
    download: resource.downloadable && resource.teachingFile?.downloadable !== false,
    visible: true,
    mime: resource.teachingFile?.mime || resource.mime || '',
    name: resource.teachingFile?.name || resource.fileName || resource.title,
    bytes: resource.teachingFile?.bytes ?? resource.bytes ?? 0,
  };

  async function downloadFile() {
    setDownloading(true);
    setError('');
    try { await downloadFromSignedLink(endpoint, file.name); }
    catch (failure) { setError((failure as Error).message); }
    finally { setDownloading(false); }
  }

  return <article className="resource-card" aria-label={resource.title}>
    <div className="resource-card-top">
      <div><strong>{resource.title}</strong>{resource.description && <p>{resource.description}</p>}
        <small>{resource.kind} · {resource.language}{file.bytes > 0 ? ' · ' + formatBytes(file.bytes) : ''}</small>
      </div>
      <div className="actions">
        {(hasFile || video) && <button type="button" className="button secondary" aria-expanded={preview} onClick={() => setPreview(value => !value)}>{preview ? 'Close preview' : 'Preview'}</button>}
        {hasFile && file.download && <button type="button" className="button secondary" disabled={downloading} onClick={() => void downloadFile()}>{downloading ? 'Downloading…' : 'Download'}</button>}
        {resource.url && <a className="button secondary" href={resource.url} target="_blank" rel="noreferrer">Open link</a>}
      </div>
    </div>
    <Status error={error} />
    {preview && <div className="resource-inline-preview">
      {hasFile ? <AuthorizedFilePreview file={file} linkPath={endpoint} /> : video && <VideoLecturePlayer
        lessonId={resource.lessonId ?? ''} sectionId={resource.id} title={resource.title}
        description={resource.description} url={resource.url} files={[]} durationHint={0}
        complete={false} student={false} onConfirmed={() => {}}
      />}
    </div>}
  </article>;
}
