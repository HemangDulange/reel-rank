import { useId } from 'react';
import { starText } from '../lib/ranking';

/** One-tap whole stars (tapping the current value clears it). r is in half stars. */
export function QuickStars({ r, onRate, label }: { r: number; onRate: (v: number) => void; label: string }) {
  return (
    <span className="qs" role="group" aria-label={label}>
      {[1, 2, 3, 4, 5].map((n) => (
        <button
          key={n} type="button" aria-label={`${n} star${n > 1 ? 's' : ''}`}
          className={(r || 0) >= n * 2 ? 'on' : (r || 0) === n * 2 - 1 ? 'half' : ''}
          onClick={() => onRate(n * 2 === r ? 0 : n * 2)}
        >★</button>
      ))}
    </span>
  );
}

function StarSvg({ fill }: { fill: number }) {
  const id = 'h' + useId().replace(/:/g, '');
  return (
    <svg viewBox="0 0 24 24" aria-hidden="true">
      <defs>
        <linearGradient id={id}>
          <stop offset={fill * 100 + '%'} stopColor="var(--gold)" />
          <stop offset={fill * 100 + '%'} stopColor="var(--line)" />
        </linearGradient>
      </defs>
      <path fill={`url(#${id})`} d="M12 2.5l2.9 6.1 6.6.8-4.9 4.6 1.3 6.6L12 17.3l-5.9 3.3 1.3-6.6-4.9-4.6 6.6-.8z" />
    </svg>
  );
}

/** v1's half-star rating control: left half of a star = half star; arrows adjust; tapping the same value clears. */
export function RateControl({ r, onRate }: { r: number; onRate: (v: number) => void }) {
  return (
    <div
      className="rate" id="rate" role="slider" tabIndex={0} aria-label="Your rating" aria-valuemin={0} aria-valuemax={5}
      aria-valuenow={(r || 0) / 2} aria-valuetext={starText(r)}
      onClick={(e) => {
        const svgs = [...e.currentTarget.children] as Element[];
        const k = svgs.findIndex((s) => e.clientX <= s.getBoundingClientRect().right);
        if (k < 0) return;
        const b = svgs[k].getBoundingClientRect();
        const v = k * 2 + (e.clientX < b.left + b.width / 2 ? 1 : 2);
        onRate(v === r ? 0 : v);
      }}
      onKeyDown={(e) => {
        if (e.key === 'ArrowRight' || e.key === 'ArrowUp') {
          onRate(Math.min(10, (r || 0) + 1));
          e.preventDefault();
        }
        if (e.key === 'ArrowLeft' || e.key === 'ArrowDown') {
          onRate(Math.max(0, (r || 0) - 1));
          e.preventDefault();
        }
      }}
    >
      {[0, 1, 2, 3, 4].map((k) => <StarSvg key={k} fill={Math.max(0, Math.min(1, ((r || 0) - k * 2) / 2))} />)}
    </div>
  );
}
