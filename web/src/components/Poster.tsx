import { useEffect, useState, type ReactNode } from 'react';
import type { Candidate, Size } from '../lib/store';
import { store } from '../lib/store';

// v1's generated poster art: palette, layout and type size all come from a hash of the title id.
const PAL = [["#e8d5b5","#b3261e","#1d1a2f"],["#0f3b57","#f2c14e","#f7efe2"],["#1f4d3a","#e9c46a","#fdf6e3"],["#f4a259","#5b8e7d","#1b1b1b"],["#2b2d42","#ef233c","#edf2f4"],["#f1e3d3","#264653","#e76f51"],["#3d0c11","#e09f3e","#fff3e0"],["#a8dadc","#1d3557","#e63946"],["#ffcad4","#3a0ca3","#1b1b1b"],["#14213d","#fca311","#e5e5e5"],["#e9edc9","#283618","#bc6c25"],["#5e548e","#f4d35e","#faf0ca"]];
export function hash(s: string): number {
  let h = 2166136261;
  for (const c of s) {
    h ^= c.codePointAt(0)!;
    h = Math.imul(h, 16777619);
  }
  return h >>> 0;
}

function Art({ id }: { id: string }) {
  const h = hash(id);
  const ac = PAL[h % PAL.length][1];
  const kind = (h >>> 4) % 5;
  const r = (h >>> 8) % 100;
  let art: ReactNode;
  if (kind === 0) art = <circle cx={30 + (r % 40)} cy={38 + (r % 20)} r={22 + (r % 12)} fill={ac} />;
  else if (kind === 1) art = [0, 1, 2, 3, 4].map((i) => <rect key={i} x={0} y={12 + i * 14} width={100} height={5 + ((r + i * 7) % 6)} fill={ac} opacity={1 - i * 0.15} />);
  else if (kind === 2) art = <path d={`M0 ${70 - (r % 30)} L100 ${20 + (r % 30)} L100 150 L0 150Z`} fill={ac} />;
  else if (kind === 3) art = [34, 26, 18, 10].map((rr, i) => <circle key={i} cx={50} cy={52} r={rr} fill="none" stroke={ac} strokeWidth={3 + i} opacity={0.5 + i * 0.15} />);
  else art = Array.from({ length: 30 }, (_, i) => <circle key={i} cx={10 + (i % 6) * 16} cy={12 + Math.floor(i / 6) * 16} r={2 + ((r + i * 13) % 5)} fill={ac} />);
  return (
    <svg viewBox="0 0 100 150" preserveAspectRatio="xMidYMid slice" aria-hidden="true">
      {art}
    </svg>
  );
}

/** A poster: drawn art underneath, the TMDB image on top when there is one (it is removed if it fails to load). */
export function Poster({ f, size, own }: { f: Candidate & { id: string }; size?: Size; own?: string | null }) {
  const h = hash(f.id);
  const [bg, , ink] = PAL[h % PAL.length];
  const hasOwn = own !== undefined;
  const src = hasOwn ? (store.posterMode === 'real' ? own : null) : store.posterSrc(f.id, size);
  const [failed, setFailed] = useState<string | null>(null);
  useEffect(() => {
    if (!hasOwn) store.wantPoster(f);
  }, [f.id, hasOwn]); // eslint-disable-line react-hooks/exhaustive-deps
  const len = f.t.length;
  const fs = size === 'sm' ? 0 : len > 34 ? 15 : len > 20 ? 19 : len > 11 ? 24 : 30;
  return (
    <div className="poster" data-poster-id={hasOwn ? undefined : f.id} style={{ background: bg }}>
      <Art id={f.id} />
      {size !== 'sm' && (
        <>
          <div className="py" style={{ color: ink }}>
            {f.y || ''}
            {f.k === 'tv' ? ' · TV' : ''}
          </div>
          <div className="pt" style={{ color: ink, fontSize: (size === 'lg' ? fs * 1.25 : fs) + 'px' }}>
            {f.t}
          </div>
        </>
      )}
      {src && failed !== src && (
        <img
          className="pimg" src={src} loading="lazy" referrerPolicy="no-referrer" alt="" draggable={false}
          onLoad={() => store.imgDone.add(src)}
          onError={() => {
            store.imgDone.add(src);
            setFailed(src);
          }}
        />
      )}
    </div>
  );
}

/** Load images before showing them (the duel waits for both posters so the cards don't pop in). */
export function preloadImgs(srcs: string[], timeout = 4000): Promise<void> {
  return Promise.all(
    srcs.map(
      (s) =>
        new Promise<void>((res) => {
          const im = new Image();
          const fin = () => {
            clearTimeout(t);
            store.imgDone.add(s);
            res();
          };
          const t = setTimeout(fin, timeout);
          im.referrerPolicy = 'no-referrer';
          im.onload = () => (im.decode ? im.decode().catch(() => {}) : Promise.resolve()).then(fin);
          im.onerror = fin;
          im.src = s;
        }),
    ),
  ).then(() => undefined);
}
