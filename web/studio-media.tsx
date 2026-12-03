import { useEffect, useRef, useState } from 'react';
import * as pdfjsLib from 'pdfjs-dist';
import pdfWorkerUrl from 'pdfjs-dist/build/pdf.worker.min.mjs?url';
import {
  AlertTriangle,
  ArrowDown,
  ArrowUp,
  Check,
  Download,
  ExternalLink,
  Eye,
  EyeOff,
  File as FileIcon,
  FileText,
  Film,
  Image as ImageIcon,
  Maximize,
  Minimize,
  Pencil,
  RefreshCw,
  Trash2,
  Upload,
  ZoomIn,
  ZoomOut,
} from 'lucide-react';
import { useQueryClient } from '@tanstack/react-query';
import { videoSource } from '../shared/studio';
import {
  api,
  download,
  formatBytes,
  resolveApiUrl,
  send,
  uploadWithProgress,
  useData,
  type PathStepFile,
  type TeachingFileMeta,
  type VideoProgressRecord,
} from './api';
import { Status } from './ui';

pdfjsLib.GlobalWorkerOptions.workerSrc = pdfWorkerUrl;

type LinkInfo = { url: string; mime: string; name: string; title: string; downloadable: boolean };

function fileTypeBadge(mime: string, name = '') {
  if (mime === 'application/pdf' || name.endsWith('.pdf')) return 'PDF';
  if (mime.startsWith('image/')) return 'IMAGE';
  if (mime.startsWith('video/')) return 'VIDEO';
  if (mime.includes('wordprocessingml') || mime === 'application/msword') return 'DOCX';
  if (mime.includes('presentationml') || mime === 'application/vnd.ms-powerpoint') return 'PPTX';
  if (mime.startsWith('text/')) return name.endsWith('.md') ? 'MARKDOWN' : 'TEXT';
  return 'FILE';
}

export async function downloadFromSignedLink(linkEndpoint: string, fallbackName: string) {
  const sep = linkEndpoint.includes('?') ? '&' : '?';
  const link = await api<LinkInfo>(linkEndpoint + sep + 'download=1');
  if (link.url.startsWith('http') && !link.url.includes('/api/studio/')) {
    window.open(link.url, '_blank', 'noopener,noreferrer');
    return;
  }
  const rel = link.url.startsWith('/api') ? link.url.slice(4) : link.url;
  await download(rel, link.name || fallbackName);
}

export function PdfViewer({
  file,
  linkPath,
  onClose,
  lessonId,
  onReadingView,
}: {
  file: { fileId: string; title: string; description?: string; download: boolean; name?: string };
  linkPath?: string;
  onClose?: () => void;
  lessonId?: string;
  onReadingView?: () => void;
}) {
  const baseLink = linkPath ?? ('/studio/files/' + encodeURIComponent(file.fileId) + '/link');
  const linkQuery = useData<LinkInfo>(baseLink + '?download=0', true);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const wrapRef = useRef<HTMLDivElement>(null);
  const canvasArea = useRef<HTMLDivElement>(null);
  const reportedPage = useRef(0);
  const timeViewed = useRef(0);
  const [pdfDoc, setPdfDoc] = useState<pdfjsLib.PDFDocumentProxy | null>(null);
  const [pageNum, setPageNum] = useState(1);
  const [numPages, setNumPages] = useState(0);
  const [zoom, setZoom] = useState(1);
  const [viewerWidth, setViewerWidth] = useState(0);
  const [fullscreen, setFullscreen] = useState(false);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');

  useEffect(() => {
    const observer = new ResizeObserver(([entry]) => setViewerWidth(entry.contentRect.width));
    if (canvasArea.current) observer.observe(canvasArea.current);
    return () => observer.disconnect();
  }, []);

  useEffect(() => {
    if (!lessonId || !pdfDoc) return;
    let start = performance.now();
    let visible = !document.hidden;
    function update() {
      const now = performance.now();
      if (visible) timeViewed.current += now - start;
      start = now;
      visible = !document.hidden;
      if (lessonId && reportedPage.current) void saveReadingView(lessonId, file.fileId, reportedPage.current, Math.floor(timeViewed.current / 1000)).catch(() => {});
    }
    const interval = window.setInterval(update, 15000);
    document.addEventListener('visibilitychange', update);
    return () => {
      window.clearInterval(interval);
      document.removeEventListener('visibilitychange', update);
      update();
    };
  }, [lessonId, pdfDoc, file.fileId]);

  useEffect(() => {
    let active = true;
    let loadedDoc: pdfjsLib.PDFDocumentProxy | null = null;
    if (!linkQuery.data?.url) return;
    setLoading(true);
    setError('');
    setPageNum(1);

    const url = resolveApiUrl(linkQuery.data.url);
    fetch(url)
      .then(async resp => {
        if (!resp.ok) throw new Error('Unable to authorize PDF document.');
        return resp.arrayBuffer();
      })
      .then(buffer => pdfjsLib.getDocument({ data: new Uint8Array(buffer) }).promise)
      .then(doc => {
        if (!active) {
          void doc.destroy();
          return;
        }
        loadedDoc = doc;
        setPdfDoc(doc);
        setNumPages(doc.numPages);
        setLoading(false);
      })
      .catch(err => {
        if (!active) return;
        setError((err as Error).message || 'Could not load PDF.');
        setLoading(false);
      });

    return () => {
      active = false;
      if (loadedDoc) void loadedDoc.destroy();
    };
  }, [linkQuery.data?.url]);

  useEffect(() => {
    if (!pdfDoc || !canvasRef.current) return;
    let cancelled = false;
    let renderTask: pdfjsLib.RenderTask | null = null;
    pdfDoc.getPage(pageNum).then(page => {
      if (cancelled || !canvasRef.current) return;
      const naturalWidth = page.getViewport({ scale: 1 }).width;
      const scale = viewerWidth > 0 ? Math.min(1.25, viewerWidth / naturalWidth) : 1;
      const viewport = page.getViewport({ scale: scale * zoom });
      const dpr = Math.min(window.devicePixelRatio || 1, 2);
      const canvas = canvasRef.current;
      canvas.width = Math.floor(viewport.width * dpr);
      canvas.height = Math.floor(viewport.height * dpr);
      canvas.style.width = Math.floor(viewport.width) + 'px';
      canvas.style.height = Math.floor(viewport.height) + 'px';
      const ctx = canvas.getContext('2d');
      if (!ctx) return;
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      renderTask = page.render({ canvas, canvasContext: ctx, viewport });
      return renderTask.promise.then(() => {
        if (lessonId && !cancelled && reportedPage.current !== pageNum) {
          reportedPage.current = pageNum;
          void saveReadingView(lessonId, file.fileId, pageNum).then(onReadingView).catch(() => {});
        }
      });
    }).catch(() => {});
    return () => {
      cancelled = true;
      if (renderTask) renderTask.cancel();
    };
  }, [pdfDoc, pageNum, zoom, viewerWidth, lessonId, file.fileId, onReadingView]);

  useEffect(() => {
    const onFs = () => setFullscreen(Boolean(document.fullscreenElement));
    document.addEventListener('fullscreenchange', onFs);
    return () => document.removeEventListener('fullscreenchange', onFs);
  }, []);

  const toggleFs = () => {
    if (!wrapRef.current) return;
    if (document.fullscreenElement) void document.exitFullscreen().catch(() => {});
    else void wrapRef.current.requestFullscreen?.().catch(() => {});
  };

  return (
    <div className="pdf-viewer-shell" ref={wrapRef}>
      <div className="pdf-toolbar">
        <div className="pdf-title">
          <FileText size={17} />
          <strong>{file.title}</strong>
          {numPages > 0 && <span className="tag">Page {pageNum} of {numPages}</span>}
        </div>
        <div className="actions">
          <button type="button" className="button secondary" disabled={pageNum <= 1} onClick={() => setPageNum(p => Math.max(1, p - 1))}>Prev</button>
          <label className="pdf-page-jump">
            <span className="sr-only">Page number</span>
            <input
              type="number"
              min={1}
              max={Math.max(1, numPages)}
              value={pageNum}
              aria-label="Jump to page"
              onChange={e => {
                const v = Number(e.target.value);
                if (v >= 1 && v <= numPages) setPageNum(v);
              }}
            />
          </label>
          <button type="button" className="button secondary" disabled={pageNum >= numPages} onClick={() => setPageNum(p => Math.min(numPages, p + 1))}>Next</button>
          <button type="button" className="icon-button" aria-label="Zoom out" onClick={() => setZoom(z => Math.max(0.6, +(z - 0.15).toFixed(2)))}><ZoomOut size={17} /></button>
          <span className="pdf-zoom">{Math.round(zoom * 100)}%</span>
          <button type="button" className="icon-button" aria-label="Zoom in" onClick={() => setZoom(z => Math.min(2.4, +(z + 0.15).toFixed(2)))}><ZoomIn size={17} /></button>
          <button type="button" className="icon-button" aria-label={fullscreen ? 'Exit fullscreen' : 'Fullscreen PDF'} onClick={toggleFs}>
            {fullscreen ? <Minimize size={17} /> : <Maximize size={17} />}
          </button>
          {file.download && (
            <button
              type="button"
              className="button primary"
              onClick={() => void downloadFromSignedLink(baseLink, file.name || file.title + '.pdf').catch(e => setError((e as Error).message))}
            >
              <Download size={16} /> Download
            </button>
          )}
          {onClose && <button type="button" className="button secondary" onClick={onClose}>Close</button>}
        </div>
      </div>

      {file.description && <p className="pdf-desc">{file.description}</p>}
      <Status error={linkQuery.error?.message || error} />

      <div className="pdf-canvas-area" ref={canvasArea}>
        {(linkQuery.isPending || loading) && !error ? (
          <div className="skeleton" aria-label="Loading PDF" />
        ) : !error ? (
          <canvas ref={canvasRef} className="pdf-canvas" aria-label={'PDF page ' + pageNum} />
        ) : null}
      </div>
    </div>
  );
}

function saveReadingView(lessonId: string, fileId: string, page?: number, seconds?: number) {
  return send('/learning/lessons/' + encodeURIComponent(lessonId) + '/reading/view', 'PUT', { fileId, page, seconds });
}

export function PdfResourceDeck({
  files,
  lessonId,
}: {
  files: PathStepFile[];
  lessonId?: string;
}) {
  const pdfs = files.filter(f => f.mime === 'application/pdf' || f.name?.toLowerCase().endsWith('.pdf'));
  const others = files.filter(f => !pdfs.includes(f));
  const [selectedId, setSelectedId] = useState(pdfs[0]?.fileId ?? '');
  const activePdf = pdfs.find(p => p.fileId === selectedId) ?? pdfs[0];

  return (
    <div className="stack">
      {pdfs.length > 0 && (
        <>
          {pdfs.length > 1 && (
            <div className="pdf-switcher" role="tablist" aria-label="Lesson PDF documents">
              {pdfs.map(p => (
                <button
                  key={p.fileId}
                  type="button"
                  role="tab"
                  aria-selected={activePdf?.fileId === p.fileId}
                  className={activePdf?.fileId === p.fileId ? 'button primary' : 'button secondary'}
                  onClick={() => setSelectedId(p.fileId)}
                >
                  <FileText size={15} /> {p.title}
                </button>
              ))}
            </div>
          )}
          {activePdf && <PdfViewer key={activePdf.fileId} file={activePdf} lessonId={lessonId} />}
        </>
      )}
      {others.length > 0 && <ResourceFileList files={others} lessonId={lessonId} />}
    </div>
  );
}

export function ResourceFileList({ files, lessonId }: { files: PathStepFile[]; lessonId?: string }) {
  const [previewFile, setPreviewFile] = useState<PathStepFile | null>(null);
  const [error, setError] = useState('');
  if (!files.length) return null;
  return (
    <div className="stack">
      <Status error={error} />
      {files.map(file => {
        const badge = fileTypeBadge(file.mime ?? '', file.name);
        const canPreviewInline = badge === 'PDF' || badge === 'IMAGE' || badge === 'VIDEO' || badge === 'TEXT' || badge === 'MARKDOWN';
        return (
          <article className="resource-card" key={file.fileId}>
            <div className="resource-card-main">
              <span className="resource-badge">{badge}</span>
              <div>
                <strong>{file.title}</strong>
                {file.description && <p>{file.description}</p>}
                <small>
                  Language: {file.language}
                  {file.bytes ? ' · ' + formatBytes(file.bytes) : ''}
                  {!file.download && ' · View only'}
                </small>
              </div>
            </div>
            <div className="actions">
              {canPreviewInline && (
                <button
                  type="button"
                  className="button secondary"
                  onClick={() => setPreviewFile(previewFile?.fileId === file.fileId ? null : file)}
                >
                  <Eye size={15} /> {previewFile?.fileId === file.fileId ? 'Hide preview' : 'Open viewer'}
                </button>
              )}
              {file.download && (
                <button
                  type="button"
                  className="button secondary"
                  onClick={async () => {
                    try {
                      setError('');
                      await downloadFromSignedLink(file.linkPath ?? '/studio/files/' + encodeURIComponent(file.fileId) + '/link', file.name || file.title);
                    } catch (e) {
                      setError((e as Error).message);
                    }
                  }}
                >
                  <Download size={15} /> Download
                </button>
              )}
            </div>
            {previewFile?.fileId === file.fileId && (
              <div className="resource-inline-preview">
                <AuthorizedFilePreview file={file} lessonId={lessonId} linkPath={file.linkPath} />
              </div>
            )}
          </article>
        );
      })}
    </div>
  );
}

export function AuthorizedFilePreview({
  file,
  linkPath,
  lessonId,
}: {
  file: PathStepFile;
  linkPath?: string;
  lessonId?: string;
}) {
  const badge = fileTypeBadge(file.mime ?? '', file.name);
  const resolvedLinkPath = linkPath ?? ('/studio/files/' + encodeURIComponent(file.fileId) + '/link');
  const linkQuery = useData<LinkInfo>(resolvedLinkPath + '?download=0', badge !== 'PDF');
  const [textBody, setTextBody] = useState<string | null>(null);

  useEffect(() => {
    if ((badge === 'TEXT' || badge === 'MARKDOWN') && linkQuery.data?.url) {
      fetch(resolveApiUrl(linkQuery.data.url)).then(r => r.text()).then(setTextBody).catch(() => setTextBody('Unable to preview text file.'));
    }
  }, [badge, linkQuery.data?.url]);

  useEffect(() => {
    if (lessonId && badge !== 'PDF' && badge !== 'VIDEO' && linkQuery.data?.url) void saveReadingView(lessonId, file.fileId).catch(() => {});
  }, [badge, file.fileId, lessonId, linkQuery.data?.url]);

  if (badge === 'PDF') return <PdfViewer file={file} linkPath={resolvedLinkPath} lessonId={lessonId} />;
  if (linkQuery.isPending) return <div className="skeleton" aria-label="Loading preview" />;
  if (linkQuery.error) return <Status error={linkQuery.error.message} />;
  if (!linkQuery.data) return null;
  const resolved = resolveApiUrl(linkQuery.data.url);

  if (badge === 'IMAGE') return <img src={resolved} alt={file.title} className="preview-image" />;
  if (badge === 'VIDEO') return <video src={resolved} controls playsInline className="video-element" />;
  if (badge === 'TEXT' || badge === 'MARKDOWN') return <pre className="lesson-example">{textBody ?? 'Loading…'}</pre>;
  return <p className="muted">Preview is unavailable for this format; download the file to open it locally.</p>;
}

export function VideoLecturePlayer({
  lessonId,
  sectionId,
  title,
  description,
  url,
  files,
  durationHint,
  complete,
  videoProgress,
  student,
  onConfirmed,
  onPlaybackProgress,
  previousWatchedSeconds,
}: {
  lessonId: string;
  sectionId: string;
  title: string;
  description?: string;
  url: string;
  files: PathStepFile[];
  durationHint: number;
  complete: boolean;
  videoProgress?: VideoProgressRecord | null;
  student: boolean;
  onConfirmed: () => void;
  onPlaybackProgress?: (watchedSeconds: number, durationSeconds: number) => Promise<void>;
  previousWatchedSeconds?: number;
}) {
  const uploadedVideo = files.find(f => f.mime?.startsWith('video/'));
  const fileLink = useData<LinkInfo>(
    (uploadedVideo?.linkPath ?? '/studio/files/' + encodeURIComponent(uploadedVideo?.fileId ?? '') + '/link') + '?download=0',
    Boolean(uploadedVideo),
  );
  const parsed = url ? videoSource(url) : null;

  const containerRef = useRef<HTMLDivElement>(null);
  const videoRef = useRef<HTMLVideoElement>(null);
  const iframeRef = useRef<HTMLIFrameElement>(null);
  const [watched, setWatched] = useState(previousWatchedSeconds ?? videoProgress?.watchedSeconds ?? 0);
  const [duration, setDuration] = useState(videoProgress?.durationSeconds || durationHint || 0);
  const [playbackStarted, setPlaybackStarted] = useState((videoProgress?.watchedSeconds ?? 0) > 0 || complete);
  const [mediaError, setMediaError] = useState('');
  const [confirmChecked, setConfirmChecked] = useState(complete);
  const [saving, setSaving] = useState(false);
  const [statusMsg, setStatusMsg] = useState('');
  const [fullscreen, setFullscreen] = useState(false);

  const lastSyncedRef = useRef(0);
  const playedAtMount = useRef(previousWatchedSeconds ?? 0);
  const playbackCallback = useRef(onPlaybackProgress);
  playbackCallback.current = onPlaybackProgress;

  function reportPlayback(seconds: number, total: number, flush = false) {
    if (!Number.isFinite(total) || total < 1) return;
    const next = Math.min(Math.ceil(total), Math.floor(playedAtMount.current + seconds));
    setWatched(next);
    setDuration(Math.ceil(total));
    if (next <= lastSyncedRef.current || (!flush && next - lastSyncedRef.current < 5)) return;
    lastSyncedRef.current = next;
    void playbackCallback.current?.(next, Math.ceil(total)).catch(err => {
      lastSyncedRef.current = 0;
      setMediaError((err as Error).message);
    });
  }

  useEffect(() => {
    if (!onPlaybackProgress || parsed?.type !== 'youtube' || !iframeRef.current) return;
    const frame = iframeRef.current;
    type Player = { getPlayerState(): number; getCurrentTime(): number; getDuration(): number; getPlaybackRate(): number };
    const youtube = window as Window & { YT?: { Player?: new (iframe: HTMLIFrameElement) => Player } };
    if (!document.querySelector('script[src="https://www.youtube.com/iframe_api"]')) {
      const script = document.createElement('script');
      script.src = 'https://www.youtube.com/iframe_api';
      script.async = true;
      document.head.append(script);
    }
    let player: Player | undefined;
    let last = 0;
    let elapsed = 0;
    let wasPlaying = false;
    const timer = window.setInterval(() => {
      if (!player && youtube.YT?.Player) player = new youtube.YT.Player(frame);
      if (typeof player?.getPlayerState !== 'function' || typeof player.getDuration !== 'function') return;
      const playing = player.getPlayerState() === 1;
      const position = player.getCurrentTime();
      const change = position - last;
      if (wasPlaying && change > 0 && change <= (player.getPlaybackRate() || 1) * 2) elapsed += change;
      reportPlayback(elapsed, player.getDuration(), wasPlaying && !playing);
      wasPlaying = playing;
      last = position;
    }, 1000);
    return () => window.clearInterval(timer);
  }, [Boolean(onPlaybackProgress), parsed?.type, url]);

  const syncProgress = async (nextWatched: number, nextDur: number, nextMaxPos: number, confirmed?: boolean) => {
    if (!student) return;
    try {
      await send('/studio/lessons/' + lessonId + '/videos/' + sectionId + '/progress', 'PUT', {
        watchedSeconds: Math.round(nextWatched),
        durationSeconds: Math.round(nextDur),
        maxPositionSeconds: Math.round(nextMaxPos),
        ...(confirmed ? { confirmed: true } : {}),
      });
      if (confirmed) {
        setStatusMsg('Video completion recorded.');
        onConfirmed();
      }
    } catch (err) {
      setMediaError((err as Error).message);
    }
  };

  // Track active play timer for YouTube embeds when student starts playback or opens player interaction
  useEffect(() => {
    if (onPlaybackProgress || !student || !parsed || parsed.type === 'direct' || !playbackStarted || complete) return;
    const interval = window.setInterval(() => {
      setWatched(prev => {
        const next = prev + 1;
        if (next - lastSyncedRef.current >= 10) {
          lastSyncedRef.current = next;
          void syncProgress(next, duration, next, false);
        }
        return next;
      });
    }, 1000);
    return () => window.clearInterval(interval);
  }, [student, parsed?.type, playbackStarted, complete, duration, onPlaybackProgress]);

  useEffect(() => {
    const onFs = () => setFullscreen(Boolean(document.fullscreenElement));
    document.addEventListener('fullscreenchange', onFs);
    return () => document.removeEventListener('fullscreenchange', onFs);
  }, []);

  const toggleFullscreen = () => {
    if (!containerRef.current) return;
    if (document.fullscreenElement) void document.exitFullscreen().catch(() => {});
    else void containerRef.current.requestFullscreen?.().catch(() => {});
  };

  const directSrc = uploadedVideo && fileLink.data ? resolveApiUrl(fileLink.data.url) : parsed?.type === 'direct' ? parsed.url : '';
  const reportNativePlayback = (flush = false) => {
    const video = videoRef.current;
    if (!video) return;
    let seconds = 0;
    for (let index = 0; index < video.played.length; index++) seconds += video.played.end(index) - video.played.start(index);
    const duration = Number.isFinite(video.duration) ? video.duration : video.ended ? video.currentTime : 0;
    reportPlayback(seconds, duration, flush);
  };

  return (
    <div className="video-lecture-card" ref={containerRef}>
      <div className="video-header">
        <div>
          <h3>{title}</h3>
          {description && <p className="muted">{description}</p>}
        </div>
        <div className="actions">
          {duration > 0 && <span className="tag">{Math.ceil(duration / 60)} min</span>}
          {watched > 0 && <span className="tag">{Math.floor(watched / 60)}m {watched % 60}s watched</span>}
          <button type="button" className="button secondary" onClick={toggleFullscreen}>
            {fullscreen ? <><Minimize size={15} /> Exit fullscreen</> : <><Maximize size={15} /> Fullscreen</>}
          </button>
        </div>
      </div>

      {mediaError && (
        <div className="video-unavailable" role="alert">
          <AlertTriangle size={20} />
          <div>
            <strong>Video playback issue</strong>
            <p>{mediaError} If the video is private, deleted, or embedding-restricted, report it to faculty or open the direct link if permitted.</p>
          </div>
        </div>
      )}

      {!url && !uploadedVideo ? (
        <div className="video-unavailable">
          <Film size={20} />
          <div><strong>No video source configured</strong><p>Your instructor has not linked a video for this lecture yet.</p></div>
        </div>
      ) : url && !parsed && !uploadedVideo ? (
        <div className="video-unavailable" role="alert">
          <AlertTriangle size={20} />
          <div><strong>Unavailable or unsupported video link</strong><p>This video URL cannot be played safely in the embedded player.</p></div>
        </div>
      ) : directSrc ? (
        <div className="video-frame-wrap">
          <video
            ref={videoRef}
            className="video-element"
            controls
            playsInline
            src={directSrc}
            onLoadedMetadata={() => {
              const d = videoRef.current?.duration;
              if (d && Number.isFinite(d)) setDuration(Math.round(d));
            }}
            onPlay={() => setPlaybackStarted(true)}
            onTimeUpdate={() => {
              if (onPlaybackProgress) return reportNativePlayback();
              const v = videoRef.current;
              if (!v) return;
              const cur = Math.round(v.currentTime);
              setWatched(prev => {
                const next = Math.max(prev, cur);
                if (next - lastSyncedRef.current >= 8) {
                  lastSyncedRef.current = next;
                  void syncProgress(next, Math.round(v.duration || duration), cur, false);
                }
                return next;
              });
            }}
            onEnded={() => {
              if (onPlaybackProgress) return reportNativePlayback(true);
              const v = videoRef.current;
              const dur = Math.round(v?.duration || duration);
              setWatched(prev => Math.max(prev, dur));
              void syncProgress(Math.max(watched, dur), dur, dur, false);
            }}
            onPause={onPlaybackProgress ? () => reportNativePlayback(true) : undefined}
            onError={() => setMediaError('The video file could not be loaded or is unavailable.')}
          />
        </div>
      ) : parsed && (parsed.type === 'youtube' || parsed.type === 'youtube_playlist') ? (
        <div className="video-frame-wrap" onMouseDown={() => setPlaybackStarted(true)}>
          <iframe
            ref={iframeRef}
            className="video-iframe"
            src={parsed.embedUrl + (parsed.embedUrl.includes('?') ? '&' : '?') + 'rel=0&modestbranding=1' +
              (onPlaybackProgress ? '&enablejsapi=1&origin=' + encodeURIComponent(window.location.origin) : '')}
            title={title}
            allow="accelerometer; autoplay; clipboard-write; encrypted-media; gyroscope; picture-in-picture; fullscreen"
            allowFullScreen
            onLoad={() => {
              // Viewing iframe alone never completes the video; mark player loaded only
            }}
            onError={() => setMediaError('YouTube video is private, deleted, unavailable, or restricted.')}
          />
        </div>
      ) : fileLink.isPending ? (
        <div className="skeleton" aria-label="Loading video" />
      ) : null}

      {parsed && (parsed.type === 'youtube' || parsed.type === 'youtube_playlist') && (
        <div className="video-youtube-bar">
          <small>
            Playing via privacy-enhanced YouTube embed. If the video shows “Video unavailable” or “Playback on other websites has been disabled”, it may be private, deleted, or restricted by the uploader.
          </small>
          <div className="actions">
            {!onPlaybackProgress && !playbackStarted && student && !complete && (
              <button type="button" className="button secondary" onClick={() => setPlaybackStarted(true)}>
                Start watch timer
              </button>
            )}
            <a className="text-link" href={url} target="_blank" rel="noreferrer">
              <ExternalLink size={14} /> Open source link
            </a>
          </div>
        </div>
      )}

      {student && !onPlaybackProgress && (
        <div className="video-confirm-box">
          {complete ? (
            <Status message="Video lecture watched and confirmed complete." />
          ) : (
            <>
              <label className="radio">
                <input
                  type="checkbox"
                  checked={confirmChecked}
                  onChange={e => setConfirmChecked(e.target.checked)}
                />
                <span>I confirm I watched this video lecture and understood the key points.</span>
              </label>
              <button
                type="button"
                className="button primary"
                disabled={!confirmChecked || saving}
                onClick={async () => {
                  setSaving(true);
                  setMediaError('');
                  try {
                    await syncProgress(Math.max(watched, 1), duration, watched, true);
                  } finally {
                    setSaving(false);
                  }
                }}
              >
                <Check size={16} /> {saving ? 'Saving…' : 'Confirm video completed'}
              </button>
              <Status message={statusMsg} />
            </>
          )}
        </div>
      )}
    </div>
  );
}

export function PersonalContentManager({
  lessonId,
  files,
  onAttachToSection,
}: {
  lessonId: string;
  files: TeachingFileMeta[];
  onAttachToSection?: (file: TeachingFileMeta) => void;
}) {
  const cache = useQueryClient();
  const [selectedFile, setSelectedFile] = useState<File | null>(null);
  const [title, setTitle] = useState('');
  const [description, setDescription] = useState('');
  const [language, setLanguage] = useState<'English' | 'Telugu' | 'Both'>('Both');
  const [published, setPublished] = useState(true);
  const [downloadable, setDownloadable] = useState(true);
  const [progress, setProgress] = useState<number | null>(null);
  const [error, setError] = useState('');
  const [message, setMessage] = useState('');
  const [editingId, setEditingId] = useState('');
  const [editTitle, setEditTitle] = useState('');
  const [editDesc, setEditDesc] = useState('');
  const [editLang, setEditLang] = useState<'English' | 'Telugu' | 'Both'>('Both');
  const [previewId, setPreviewId] = useState('');

  const invalidate = () => void cache.invalidateQueries();

  const handleUpload = async () => {
    if (!selectedFile) return;
    setError('');
    setMessage('');
    setProgress(0);
    try {
      const form = new FormData();
      form.append('file', selectedFile);
      if (title.trim()) form.append('title', title.trim());
      if (description.trim()) form.append('description', description.trim());
      form.append('language', language);
      form.append('published', String(published));
      form.append('downloadable', String(downloadable));
      const uploaded = await uploadWithProgress<{ assessmentJob?: { deduplicated?: boolean; job?: unknown } | null }>('/studio/lessons/' + lessonId + '/files', form, setProgress);
      setSelectedFile(null);
      setTitle('');
      setDescription('');
      setMessage(
        uploaded?.assessmentJob?.job && !uploaded.assessmentJob.deduplicated
          ? 'Uploaded "' + (title.trim() || selectedFile.name) + '". Automatic AI assessment generation queued.'
          : 'Uploaded "' + (title.trim() || selectedFile.name) + '".',
      );
      invalidate();
    } catch (err) {
      setError((err as Error).message);
    } finally {
      window.setTimeout(() => setProgress(null), 800);
    }
  };

  const handleReplace = async (fileId: string, replacement: File) => {
    setError('');
    setMessage('');
    setProgress(0);
    try {
      const form = new FormData();
      form.append('file', replacement);
      await uploadWithProgress('/studio/files/' + fileId + '/replace', form, setProgress);
      setMessage('Replaced file cleanly.');
      invalidate();
    } catch (err) {
      setError((err as Error).message);
    } finally {
      window.setTimeout(() => setProgress(null), 800);
    }
  };

  const reorderFile = async (index: number, delta: -1 | 1) => {
    const target = index + delta;
    if (target < 0 || target >= files.length) return;
    const next = [...files];
    const [moved] = next.splice(index, 1);
    next.splice(target, 0, moved);
    await send('/studio/lessons/' + lessonId + '/files/reorder', 'POST', { fileIds: next.map(f => f.id) });
    invalidate();
  };

  return (
    <div className="card stack">
      <div className="list-row">
        <div>
          <h3>Upload PDF & Teaching Content</h3>
          <small>Supported: PDF, DOC, DOCX, PPT, PPTX, JPG, JPEG, PNG, WEBP, MP4, WEBM, TXT, MD, CSV. Stored privately with signed URL access.</small>
        </div>
      </div>

      <div className="upload-panel">
        <div className="editor-columns">
          <label>
            Upload PDF, DOC, DOCX, PPT, Image, or MP4
            <input
              type="file"
              accept=".pdf,.doc,.docx,.ppt,.pptx,.jpg,.jpeg,.png,.webp,.mp4,.webm,.txt,.md,.csv"
              onChange={e => {
                const f = e.target.files?.[0] ?? null;
                setSelectedFile(f);
                if (f && !title) setTitle(f.name.replace(/\.[^.]+$/, ''));
              }}
            />
          </label>
          <label>
            Resource title
            <input value={title} onChange={e => setTitle(e.target.value)} placeholder="e.g. Day 1 Visual Notes PDF" />
          </label>
          <label>
            Language
            <select value={language} onChange={e => setLanguage(e.target.value as 'English' | 'Telugu' | 'Both')}>
              <option value="Both">Both (EN + TE)</option>
              <option value="English">English</option>
              <option value="Telugu">Telugu</option>
            </select>
          </label>
        </div>
        <label>
          Description
          <textarea rows={2} value={description} onChange={e => setDescription(e.target.value)} placeholder="Optional summary of what students learn from this resource." />
        </label>
        <div className="actions">
          <label className="radio"><input type="checkbox" checked={published} onChange={e => setPublished(e.target.checked)} /> Published to students</label>
          <label className="radio"><input type="checkbox" checked={downloadable} onChange={e => setDownloadable(e.target.checked)} /> Allow download</label>
          <button type="button" className="button primary" disabled={!selectedFile || progress !== null} onClick={() => void handleUpload()}>
            <Upload size={16} /> {progress !== null ? `Uploading ${progress}%…` : 'Upload resource'}
          </button>
        </div>
        {progress !== null && (
          <div className="upload-progress">
            <progress className="meter" value={progress} max={100} />
            <small>{progress}% uploaded</small>
          </div>
        )}
      </div>

      <Status error={error} message={message} />

      {files.length > 0 && (
        <div className="stack">
          {files.map((file, idx) => {
            const badge = fileTypeBadge(file.mime, file.name);
            const isEditing = editingId === file.id;
            const isPreview = previewId === file.id;
            return (
              <article className="resource-card" key={file.id}>
                <div className="resource-card-top">
                  <div className="resource-card-main">
                    <span className="resource-badge">{badge}</span>
                    <div>
                      <strong>{file.title || file.name}</strong>
                      {file.description && <p>{file.description}</p>}
                      <small>
                        {file.name} · {formatBytes(file.bytes)} · {file.language} · {file.published ? 'Published' : 'Hidden'} · {file.downloadable ? 'Downloadable' : 'View only'}
                      </small>
                    </div>
                  </div>
                  <div className="actions">
                    <button type="button" className="icon-button" aria-label="Move resource up" disabled={idx === 0} onClick={() => void reorderFile(idx, -1)}><ArrowUp size={15} /></button>
                    <button type="button" className="icon-button" aria-label="Move resource down" disabled={idx === files.length - 1} onClick={() => void reorderFile(idx, 1)}><ArrowDown size={15} /></button>
                    <button type="button" className="button secondary" onClick={() => setPreviewId(isPreview ? '' : file.id)}><Eye size={15} /> {isPreview ? 'Close' : 'Preview'}</button>
                    <button
                      type="button"
                      className="button secondary"
                      onClick={() => void downloadFromSignedLink('/studio/files/' + file.id + '/link', file.name).catch(e => setError((e as Error).message))}
                    >
                      <Download size={15} /> Download
                    </button>
                    {onAttachToSection && (
                      <button type="button" className="button primary" onClick={() => onAttachToSection(file)}>
                        Attach to section
                      </button>
                    )}
                    <button
                      type="button"
                      className="button secondary"
                      onClick={() => {
                        setEditingId(isEditing ? '' : file.id);
                        setEditTitle(file.title || file.name);
                        setEditDesc(file.description);
                        setEditLang(file.language);
                      }}
                    >
                      <Pencil size={15} /> Rename
                    </button>
                    <button
                      type="button"
                      className="button secondary"
                      onClick={() => void send('/studio/files/' + file.id, 'PATCH', { published: !file.published }).then(invalidate).catch(e => setError((e as Error).message))}
                    >
                      {file.published ? <><EyeOff size={15} /> Unpublish</> : <><Eye size={15} /> Publish</>}
                    </button>
                    <label className="button secondary file-replace-btn">
                      <RefreshCw size={15} /> Replace
                      <input
                        type="file"
                        hidden
                        accept=".pdf,.doc,.docx,.ppt,.pptx,.jpg,.jpeg,.png,.webp,.mp4,.webm,.txt,.md,.csv"
                        onChange={e => {
                          const f = e.target.files?.[0];
                          if (f) void handleReplace(file.id, f);
                        }}
                      />
                    </label>
                    <button
                      type="button"
                      className="button secondary"
                      onClick={() => {
                        if (!window.confirm('Delete "' + (file.title || file.name) + '"?')) return;
                        void send('/studio/files/' + file.id + '?force=1', 'DELETE').then(invalidate).catch(e => setError((e as Error).message));
                      }}
                    >
                      <Trash2 size={15} /> Delete
                    </button>
                  </div>
                </div>

                {isEditing && (
                  <div className="editor-record">
                    <div className="editor-columns">
                      <label>Title<input value={editTitle} onChange={e => setEditTitle(e.target.value)} /></label>
                      <label>
                        Language
                        <select value={editLang} onChange={e => setEditLang(e.target.value as 'English' | 'Telugu' | 'Both')}>
                          <option value="Both">Both</option>
                          <option value="English">English</option>
                          <option value="Telugu">Telugu</option>
                        </select>
                      </label>
                    </div>
                    <label>Description<textarea rows={2} value={editDesc} onChange={e => setEditDesc(e.target.value)} /></label>
                    <div className="actions">
                      <button
                        type="button"
                        className="button primary"
                        onClick={async () => {
                          await send('/studio/files/' + file.id, 'PATCH', { title: editTitle, description: editDesc, language: editLang });
                          setEditingId('');
                          invalidate();
                        }}
                      >
                        Save details
                      </button>
                      <button type="button" className="button secondary" onClick={() => setEditingId('')}>Cancel</button>
                    </div>
                  </div>
                )}

                {isPreview && (
                  <div className="resource-inline-preview">
                    <AuthorizedFilePreview
                      file={{
                        fileId: file.id,
                        title: file.title || file.name,
                        description: file.description,
                        language: file.language,
                        download: true,
                        visible: true,
                        mime: file.mime,
                        bytes: file.bytes,
                        name: file.name,
                      }}
                    />
                  </div>
                )}
              </article>
            );
          })}
        </div>
      )}
    </div>
  );
}
