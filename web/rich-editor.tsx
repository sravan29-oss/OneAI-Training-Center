import { useRef, useState } from 'react';
import { Bold, Code2, Eye, Heading2, Heading3, Image as ImageIcon, Italic, Link2, List, ListOrdered, MessageSquareQuote, Pencil, Sigma, Table2 } from 'lucide-react';
import type { TeachingFileMeta } from './api';
import { RichRenderer } from './rich-renderer';

export function RichEditor({
  label,
  value,
  onChange,
  language = 'en',
  rows = 8,
  files = [],
  placeholder,
}: {
  label: string;
  value: string;
  onChange: (next: string) => void;
  language?: 'en' | 'te';
  rows?: number;
  files?: TeachingFileMeta[];
  placeholder?: string;
}) {
  const [mode, setMode] = useState<'edit' | 'split' | 'preview'>('edit');
  const [imagePicker, setImagePicker] = useState(false);
  const ref = useRef<HTMLTextAreaElement>(null);

  const images = files.filter(f => f.mime.startsWith('image/'));

  const insertAround = (before: string, after = '', fallback = 'text') => {
    const el = ref.current;
    if (!el) {
      onChange(value + before + fallback + after);
      return;
    }
    const start = el.selectionStart ?? value.length;
    const end = el.selectionEnd ?? value.length;
    const selected = value.slice(start, end) || fallback;
    const next = value.slice(0, start) + before + selected + after + value.slice(end);
    onChange(next);
    window.requestAnimationFrame(() => {
      el.focus();
      el.setSelectionRange(start + before.length, start + before.length + selected.length);
    });
  };

  const insertBlock = (block: string) => {
    const el = ref.current;
    const pos = el?.selectionStart ?? value.length;
    const prefix = pos > 0 && value[pos - 1] !== '\n' ? '\n\n' : '';
    const next = value.slice(0, pos) + prefix + block + '\n' + value.slice(pos);
    onChange(next);
    window.requestAnimationFrame(() => el?.focus());
  };

  return (
    <div className="rich-editor">
      <div className="rich-editor-head">
        <span className="rich-editor-label">{label}</span>
        <div className="segmented" role="group" aria-label="Editor view mode">
          <button type="button" aria-pressed={mode === 'edit'} onClick={() => setMode('edit')}><Pencil size={13} /> Write</button>
          <button type="button" aria-pressed={mode === 'split'} onClick={() => setMode('split')}>Split</button>
          <button type="button" aria-pressed={mode === 'preview'} onClick={() => setMode('preview')}><Eye size={13} /> Preview</button>
        </div>
      </div>

      {mode !== 'preview' && (
        <div className="rich-toolbar" role="toolbar" aria-label="Formatting tools">
          <button type="button" title="Heading 2" onClick={() => insertBlock('## Section Heading')}><Heading2 size={15} /></button>
          <button type="button" title="Heading 3" onClick={() => insertBlock('### Subheading')}><Heading3 size={15} /></button>
          <button type="button" title="Bold" onClick={() => insertAround('**', '**', 'bold text')}><Bold size={15} /></button>
          <button type="button" title="Italic" onClick={() => insertAround('*', '*', 'italic text')}><Italic size={15} /></button>
          <button type="button" title="Bullet list" onClick={() => insertBlock('- Key point one\n- Key point two')}><List size={15} /></button>
          <button type="button" title="Numbered list" onClick={() => insertBlock('1. First step\n2. Second step')}><ListOrdered size={15} /></button>
          <button type="button" title="Table" onClick={() => insertBlock('| Concept | Explanation |\n| --- | --- |\n| Input | Data sent to model |\n| Output | Model prediction |')}><Table2 size={15} /></button>
          <button type="button" title="Code block" onClick={() => insertBlock('```python\n# Example code\nprint("Hello AI")\n```')}><Code2 size={15} /></button>
          <button type="button" title="Callout note" onClick={() => insertBlock('> [!NOTE]\n> Key takeaway or important caution for learners.')}><MessageSquareQuote size={15} /></button>
          <button type="button" title="Math formula" onClick={() => insertAround('$', '$', 'y = wx + b')}><Sigma size={15} /></button>
          <button type="button" title="Link" onClick={() => insertAround('[', '](https://example.com)', 'Resource link')}><Link2 size={15} /></button>
          <button type="button" title="Insert image" onClick={() => setImagePicker(v => !v)}><ImageIcon size={15} /></button>
        </div>
      )}

      {imagePicker && mode !== 'preview' && (
        <div className="rich-image-picker">
          {images.length ? (
            <div className="actions">
              {images.map(img => (
                <button
                  key={img.id}
                  type="button"
                  className="button secondary"
                  onClick={() => {
                    insertBlock(`![${img.title || img.name}](teaching-file:${img.id})`);
                    setImagePicker(false);
                  }}
                >
                  Insert {img.title || img.name}
                </button>
              ))}
            </div>
          ) : (
            <small>Upload a PNG, JPG, or WEBP in Personal Content Uploads below to insert it here, or paste `![caption](https://...)`.</small>
          )}
        </div>
      )}

      <div className={mode === 'split' ? 'rich-split' : ''}>
        {mode !== 'preview' && (
          <textarea
            ref={ref}
            lang={language}
            rows={rows}
            value={value}
            onChange={e => onChange(e.target.value)}
            placeholder={placeholder}
            aria-label={label}
          />
        )}
        {mode !== 'edit' && (
          <div className="rich-preview-pane">
            {value.trim() ? <RichRenderer content={value} language={language} /> : <p className="muted">Nothing to preview yet.</p>}
          </div>
        )}
      </div>
    </div>
  );
}
