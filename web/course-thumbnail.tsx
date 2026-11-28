import { useEffect, useState } from 'react';
import { BookOpen } from 'lucide-react';
import { authenticatedBlob, resolveApiUrl, type Course } from './api';

export async function cropThumbnailImage(
  file: File,
  options: { zoom: number; offsetX: number; offsetY: number },
): Promise<File> {
  const { zoom, offsetX, offsetY } = options;
  if (zoom === 1 && offsetX === 0 && offsetY === 0) return file;

  return new Promise(resolve => {
    const objectUrl = URL.createObjectURL(file);
    const img = new Image();
    img.onload = () => {
      try {
        const targetW = 1280;
        const targetH = 720;
        const canvas = document.createElement('canvas');
        canvas.width = targetW;
        canvas.height = targetH;
        const ctx = canvas.getContext('2d');
        if (!ctx) {
          URL.revokeObjectURL(objectUrl);
          resolve(file);
          return;
        }
        const scaleBase = Math.max(targetW / img.width, targetH / img.height) * Math.max(1, zoom);
        const drawW = img.width * scaleBase;
        const drawH = img.height * scaleBase;
        const maxShiftX = Math.max(0, (drawW - targetW) / 2);
        const maxShiftY = Math.max(0, (drawH - targetH) / 2);
        const dx = (targetW - drawW) / 2 - (offsetX / 50) * maxShiftX;
        const dy = (targetH - drawH) / 2 - (offsetY / 50) * maxShiftY;
        ctx.drawImage(img, dx, dy, drawW, drawH);
        const outMime = file.type === 'image/png' || file.type === 'image/webp' ? file.type : 'image/jpeg';
        const outExt = outMime === 'image/png' ? 'png' : outMime === 'image/webp' ? 'webp' : 'jpg';
        const baseName = file.name.replace(/\.[^.]+$/, '') || 'course-cover';
        canvas.toBlob(
          blob => {
            URL.revokeObjectURL(objectUrl);
            if (!blob || blob.size > 5 * 1024 * 1024) {
              resolve(file);
              return;
            }
            resolve(new File([blob], `${baseName}.${outExt}`, { type: outMime }));
          },
          outMime,
          0.9,
        );
      } catch {
        URL.revokeObjectURL(objectUrl);
        resolve(file);
      }
    };
    img.onerror = () => {
      URL.revokeObjectURL(objectUrl);
      resolve(file);
    };
    img.src = objectUrl;
  });
}

export function CourseThumbnail({
  course,
  adminPreview = false,
  privatePreview = false,
  className = '',
}: {
  course: Pick<Course, 'id' | 'title' | 'thumbnail'> & { publicVisible?: boolean; published?: boolean };
  adminPreview?: boolean;
  privatePreview?: boolean;
  className?: string;
}) {
  const [previewUrl, setPreviewUrl] = useState('');
  const [failed, setFailed] = useState(false);
  const useAuthenticatedPreview =
    Boolean(course.thumbnail?.startsWith('/api/studio/courses/'))
    && (adminPreview || privatePreview || course.publicVisible === false || course.published === false);

  useEffect(() => {
    setFailed(false);
    if (!useAuthenticatedPreview || !course.id) {
      setPreviewUrl('');
      return;
    }
    let active = true;
    let objectUrl = '';
    authenticatedBlob('/studio/courses/' + encodeURIComponent(course.id) + '/thumbnail/preview')
      .then(blob => {
        objectUrl = URL.createObjectURL(blob);
        if (active) setPreviewUrl(objectUrl);
        else URL.revokeObjectURL(objectUrl);
      })
      .catch(() => {
        if (active) setFailed(true);
      });
    return () => {
      active = false;
      if (objectUrl) URL.revokeObjectURL(objectUrl);
      setPreviewUrl('');
    };
  }, [useAuthenticatedPreview, course.id, course.thumbnail]);

  const src = useAuthenticatedPreview
    ? previewUrl
    : course.thumbnail
      ? resolveApiUrl(course.thumbnail)
      : '';

  return (
    <div className={'course-thumbnail ' + className}>
      {src && !failed ? (
        <img
          src={src}
          alt={course.title + ' course cover'}
          width={1280}
          height={720}
          loading={useAuthenticatedPreview ? 'eager' : 'lazy'}
          decoding="async"
          onError={() => setFailed(true)}
        />
      ) : (
        <span className="course-thumbnail-fallback">
          <BookOpen size={30} aria-hidden="true" />
          <small>One AI Training Center</small>
        </span>
      )}
    </div>
  );
}
