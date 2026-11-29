import { useEffect, useRef } from 'react';
import { ArrowRight } from 'lucide-react';
import './home-intro.css';

const nodes = [
  { label: 'Learn', x: 151, y: 58 },
  { label: 'AI Tools', x: 374, y: 48 },
  { label: 'Create', x: 508, y: 110 },
  { label: 'Code', x: 505, y: 221 },
  { label: 'Practice', x: 344, y: 263 },
  { label: 'Build', x: 132, y: 248 },
  { label: 'Grow', x: 78, y: 151 },
];

export function HomeIntro() {
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const dialog = ref.current;
    if (!dialog || !dialog.showModal) return;
    const motion = window.matchMedia('(prefers-reduced-motion: reduce)');
    const navigation = performance.getEntriesByType('navigation')[0];
    if (motion.matches || window.location.hash ||
        (navigation && new URL(navigation.name).pathname !== '/')) return;
    const close = () => { if (dialog.open) dialog.close(); };
    let timer: number;
    const frame = requestAnimationFrame(() => {
      try {
        if (sessionStorage.getItem('one-ai-home-intro')) return;
        sessionStorage.setItem('one-ai-home-intro', 'seen');
        dialog.showModal();
        timer = window.setTimeout(close, 3500);
      } catch { close(); }
    });
    motion.addEventListener('change', close);
    return () => {
      cancelAnimationFrame(frame);
      clearTimeout(timer);
      motion.removeEventListener('change', close);
      close();
    };
  }, []);

  return <dialog className="home-intro" ref={ref} aria-label="Welcome to One AI Training Center">
    <div className="intro-particles" aria-hidden="true" />
    <div className="intro-stage" aria-hidden="true">
      <svg className="intro-network" viewBox="0 0 600 320" focusable="false">
        <g className="intro-orbits">
          <ellipse cx="300" cy="156" rx="235" ry="88" transform="rotate(-12 300 156)" />
          <ellipse cx="300" cy="156" rx="192" ry="106" transform="rotate(19 300 156)" />
        </g>
        {nodes.map(({ label, x, y }) => <g key={label}>
          <path className="intro-wire" d={`M300 156 Q${(x + 300) / 2} ${y} ${x} ${y}`} pathLength="1" />
          <circle className="intro-dot" cx={x} cy={y} r="4" />
          <text x={x} y={y + 23} textAnchor="middle">{label}</text>
        </g>)}
        <circle className="intro-core-ring" cx="300" cy="156" r="26" />
        <circle className="intro-core" cx="300" cy="156" r="11" />
      </svg>
      <div className="intro-brand">
        <img src="/one-ai-logo.webp" width="230" height="106" alt="" />
        <strong>ONE AI TRAINING CENTER</strong>
        <small>LEARN • BUILD • PRACTICE • GROW</small>
      </div>
    </div>
    <button className="intro-skip" type="button" onClick={() => ref.current?.close()}>
      Skip intro <ArrowRight size={16} aria-hidden="true" />
    </button>
  </dialog>;
}
