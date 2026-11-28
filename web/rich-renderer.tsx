import { useState, type ReactNode } from 'react';
import Markdown from 'react-markdown';
import remarkGfm from 'remark-gfm';
import katex from 'katex';
import 'katex/dist/katex.min.css';
import { AlertTriangle, Check, Copy, Info, Lightbulb, ShieldAlert } from 'lucide-react';
import { resolveApiUrl, useData } from './api';

type Segment =
  | { type: 'markdown'; value: string }
  | { type: 'math-block'; value: string }
  | { type: 'math-inline'; value: string };

function splitMath(input: string): Segment[] {
  const segments: Segment[] = [];
  // Preserve fenced code blocks and inline code untouched so $ inside code is never treated as math
  const codePattern = /```[\s\S]*?```|`[^`\n]+`/g;
  let lastIndex = 0;
  let match: RegExpExecArray | null;

  const pushTextWithMath = (text: string) => {
    const mathPattern = /\$\$([\s\S]+?)\$\$|\$([^$\n]+?)\$/g;
    let mLast = 0;
    let mMatch: RegExpExecArray | null;
    while ((mMatch = mathPattern.exec(text)) !== null) {
      if (mMatch.index > mLast) segments.push({ type: 'markdown', value: text.slice(mLast, mMatch.index) });
      if (mMatch[1] !== undefined) segments.push({ type: 'math-block', value: mMatch[1].trim() });
      else if (mMatch[2] !== undefined) segments.push({ type: 'math-inline', value: mMatch[2].trim() });
      mLast = mMatch.index + mMatch[0].length;
    }
    if (mLast < text.length) segments.push({ type: 'markdown', value: text.slice(mLast) });
  };

  while ((match = codePattern.exec(input)) !== null) {
    if (match.index > lastIndex) pushTextWithMath(input.slice(lastIndex, match.index));
    segments.push({ type: 'markdown', value: match[0] });
    lastIndex = match.index + match[0].length;
  }
  if (lastIndex < input.length) pushTextWithMath(input.slice(lastIndex));
  return segments;
}

function MathSpan({ tex, displayMode }: { tex: string; displayMode: boolean }) {
  const html = katex.renderToString(tex, { displayMode, throwOnError: false, strict: false });
  return displayMode ? (
    <div className="math-block" dangerouslySetInnerHTML={{ __html: html }} />
  ) : (
    <span className="math-inline" dangerouslySetInnerHTML={{ __html: html }} />
  );
}

function AuthorizedImage({ src, alt }: { src: string; alt?: string }) {
  const fileId = src.startsWith('teaching-file:') ? src.slice('teaching-file:'.length) : '';
  const query = useData<{ url: string }>('/studio/files/' + encodeURIComponent(fileId) + '/link', !!fileId);
  const resolved = fileId ? (query.data ? resolveApiUrl(query.data.url) : '') : src;
  if (!resolved) return <span className="muted">[Loading image…]</span>;
  return <img src={resolved} alt={alt ?? ''} className="rich-image" loading="lazy" />;
}

function CodeBlock({ children, className }: { children?: ReactNode; className?: string }) {
  const [copied, setCopied] = useState(false);
  const text = String(children ?? '').replace(/\n$/, '');
  const isBlock = Boolean(className) || text.includes('\n');
  if (!isBlock) return <code className="inline-code">{children}</code>;
  return (
    <div className="code-card">
      <div className="code-card-bar">
        <span>{className?.replace('language-', '') || 'text'}</span>
        <button
          type="button"
          className="code-copy"
          onClick={() => {
            void navigator.clipboard?.writeText(text).then(() => {
              setCopied(true);
              window.setTimeout(() => setCopied(false), 1600);
            }).catch(() => {});
          }}
        >
          {copied ? <><Check size={13} /> Copied</> : <><Copy size={13} /> Copy</>}
        </button>
      </div>
      <pre><code>{text}</code></pre>
    </div>
  );
}

const calloutMeta: Record<string, { label: string; cls: string; Icon: typeof Info }> = {
  NOTE: { label: 'Note', cls: 'callout-note', Icon: Info },
  TIP: { label: 'Tip', cls: 'callout-tip', Icon: Lightbulb },
  IMPORTANT: { label: 'Important', cls: 'callout-important', Icon: Info },
  WARNING: { label: 'Warning', cls: 'callout-warning', Icon: AlertTriangle },
  CAUTION: { label: 'Caution', cls: 'callout-caution', Icon: ShieldAlert },
};

function renderMarkdownBlock(value: string, key: number) {
  return (
    <Markdown
      key={key}
      remarkPlugins={[remarkGfm]}
      components={{
        a: ({ href, children }) => {
          const safe = href && /^(https?:\/\/|\/)/i.test(href) ? href : undefined;
          return safe ? <a href={safe} target="_blank" rel="noreferrer">{children}</a> : <span>{children}</span>;
        },
        img: ({ src, alt }) => (src ? <AuthorizedImage src={src} alt={alt} /> : null),
        pre: ({ children }) => <>{children}</>,
        code: ({ children, className }) => <CodeBlock className={className}>{children}</CodeBlock>,
        table: ({ children }) => <div className="table-wrap"><table>{children}</table></div>,
        blockquote: ({ children }) => {
          const textContent = extractText(children).trim();
          const match = textContent.match(/^\[!(NOTE|TIP|IMPORTANT|WARNING|CAUTION)\]\s*/i);
          if (match) {
            const kind = match[1].toUpperCase();
            const meta = calloutMeta[kind] ?? calloutMeta.NOTE;
            const Icon = meta.Icon;
            return (
              <aside className={'rich-callout ' + meta.cls}>
                <div className="rich-callout-head"><Icon size={16} /> <strong>{meta.label}</strong></div>
                <div className="rich-callout-body">{stripMarkerFromChildren(children)}</div>
              </aside>
            );
          }
          return <blockquote className="rich-quote">{children}</blockquote>;
        },
      }}
    >
      {value}
    </Markdown>
  );
}

function extractText(node: ReactNode): string {
  if (typeof node === 'string' || typeof node === 'number') return String(node);
  if (Array.isArray(node)) return node.map(extractText).join('');
  if (node && typeof node === 'object' && 'props' in node) {
    return extractText((node as { props?: { children?: ReactNode } }).props?.children);
  }
  return '';
}

function stripMarkerFromChildren(children: ReactNode): ReactNode {
  if (typeof children === 'string') return children.replace(/^\[!(NOTE|TIP|IMPORTANT|WARNING|CAUTION)\]\s*/i, '');
  if (Array.isArray(children)) return children.map((child, idx) => (idx === 0 ? stripMarkerFromChildren(child) : child));
  if (children && typeof children === 'object' && 'props' in children) {
    const el = children as { type: unknown; props: { children?: ReactNode } };
    if (el.props?.children) {
      return <>{stripMarkerFromChildren(el.props.children)}</>;
    }
  }
  return children;
}

export function RichRenderer({ content, language = 'en' }: { content: string; language?: 'en' | 'te' }) {
  if (!content.trim()) return null;
  const segments = splitMath(content);
  return (
    <div className="rich-content prose" lang={language}>
      {segments.map((seg, i) => {
        if (seg.type === 'math-block') return <MathSpan key={i} tex={seg.value} displayMode />;
        if (seg.type === 'math-inline') return <MathSpan key={i} tex={seg.value} displayMode={false} />;
        return renderMarkdownBlock(seg.value, i);
      })}
    </div>
  );
}
