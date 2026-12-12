import { DEMO, SCREENSHOTS_URL } from '../lib/demo';
import { useEffect, useRef, useState } from 'react';
import { epLabel, flatten, ratingColor, tvApi, TvError, type ChangepointsResponse, type EpisodesResponse } from '../lib/tv';

type Data = { ep: EpisodesResponse; cp: ChangepointsResponse };
const cache = new Map<string, Data>();

/** The IMDb deep dive for one show: summary sentence, season × episode heatmap, ratings line with changepoints. */
/** In the Pages demo there is no IMDb data (it can't be redistributed), so point to the screenshots instead. */
export function DemoTvNote({ id }: { id?: string }) {
  return (
    <div className="ddnote" id={id || 'ddDemo'}>
      <p><b>The TV deep dive runs on IMDb's episode ratings, which can't be shipped in this public demo.</b></p>
      <p className="dim">Run the full app locally to get episode heatmaps, rating lines with the detected quality shifts and the TV leaderboards, or <a href={SCREENSHOTS_URL} target="_blank" rel="noreferrer">see the screenshots</a>.</p>
    </div>
  );
}

export function DeepDive(props: { imdbId?: string; tmdbId?: number }) {
  return DEMO ? <DemoTvNote /> : <DeepDiveLive {...props} />;
}

function DeepDiveLive({ imdbId, tmdbId }: { imdbId?: string; tmdbId?: number }) {
  const [data, setData] = useState<Data | null>(imdbId ? cache.get(imdbId) || null : null);
  const [err, setErr] = useState('');
  useEffect(() => {
    let live = true;
    setErr('');
    (async () => {
      try {
        const id = imdbId || (tmdbId ? (await tvApi.resolve(tmdbId)).imdb_id : '');
        if (!id) throw new TvError(404, 'This show is not matched to TMDB yet: use “Wrong poster?” to pick it, then come back.');
        const hit = cache.get(id);
        if (hit) return live && setData(hit);
        const [ep, cp] = await Promise.all([tvApi.episodes(id), tvApi.changepoints(id)]);
        cache.set(id, { ep, cp });
        if (live) setData({ ep, cp });
      } catch (e) {
        if (live) setErr(e instanceof TvError ? e.message : 'Something went wrong loading the deep dive.');
      }
    })();
    return () => {
      live = false;
    };
  }, [imdbId, tmdbId]);
  if (err) return <p className="empty" id="ddErr">{err}</p>;
  if (!data) return <p className="dim" id="ddLoading">Loading IMDb episode ratings…</p>;
  const { ep, cp } = data;
  return (
    <div className="deepdive" id="deepdive">
      <p className="ddsum" id="ddSummary">{cp.summary}</p>
      <p className="dim">
        {ep.episodes} rated episodes · {ep.seasons.length} seasons
        {cp.enough && cp.mean !== undefined ? <> · average {cp.mean.toFixed(1)} · consistency {cp.consistency!.toFixed(2)} (spread ±{cp.sd!.toFixed(2)})</> : null}
      </p>
      <Heatmap ep={ep} />
      {cp.enough && <RatingLine ep={ep} cp={cp} />}
      <p className="note">Episode ratings from <a className="lnk" href={`https://www.imdb.com/title/${ep.imdb_id}/`} target="_blank" rel="noopener noreferrer">IMDb</a>, used for personal, non-commercial purposes.</p>
    </div>
  );
}

function useWidth<T extends HTMLElement>(): [React.RefObject<T>, number] {
  const ref = useRef<T>(null);
  const [w, setW] = useState(600);
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const ro = new ResizeObserver(() => setW(el.clientWidth || 600));
    ro.observe(el);
    setW(el.clientWidth || 600);
    return () => ro.disconnect();
  }, []);
  return [ref, w];
}

export function Heatmap({ ep }: { ep: EpisodesResponse }) {
  const [ref, width] = useWidth<HTMLDivElement>();
  const [tip, setTip] = useState<{ x: number; y: number; text: string } | null>(null);
  const maxEp = Math.max(...ep.seasons.map((s) => Math.max(...s.episodes.map((e) => e.episode))));
  const label = 34;
  const cell = Math.max(10, Math.min(30, Math.floor((width - label - 4) / maxEp)));
  const h = ep.seasons.length * (cell + 2) + 18;
  return (
    <div className="heat" ref={ref} style={{ position: 'relative' }}>
      <svg id="heatmap" width={label + maxEp * (cell + 2)} height={h} role="img" aria-label={`Episode ratings of ${ep.title}, by season and episode`} onMouseLeave={() => setTip(null)}>
        {Array.from({ length: maxEp }, (_, i) => (i === 0 || (i + 1) % 5 === 0) && (
          <text key={i} x={label + i * (cell + 2) + cell / 2} y={11} textAnchor="middle" className="axis">{i + 1}</text>
        ))}
        {ep.seasons.map((s, row) => (
          <g key={s.season} transform={`translate(0 ${16 + row * (cell + 2)})`}>
            <text x={label - 6} y={cell / 2 + 4} textAnchor="end" className="axis">S{s.season}</text>
            {s.episodes.map((e) => {
              const x = label + (e.episode - 1) * (cell + 2);
              const text = `${epLabel(s.season, e.episode)} · ${e.title || 'Untitled'} · ${e.rating.toFixed(1)} · ${e.votes.toLocaleString()} votes`;
              return (
                <g key={e.id} className="hc" onMouseEnter={() => setTip({ x: x + cell, y: 16 + row * (cell + 2), text })}>
                  <rect x={x} width={cell} height={cell} rx={3} fill={ratingColor(e.rating)} data-rating={e.rating}><title>{text}</title></rect>
                  {cell >= 24 && <text x={x + cell / 2} y={cell / 2 + 4} textAnchor="middle" className="hv">{e.rating.toFixed(1)}</text>}
                </g>
              );
            })}
          </g>
        ))}
      </svg>
      {tip && <div className="tip" role="tooltip" style={{ left: Math.min(tip.x + 6, width - 220), top: tip.y }}>{tip.text}</div>}
      <div className="legend" aria-hidden="true">
        {[5, 6, 7, 8, 9, 10].map((r) => <span key={r}><i style={{ background: ratingColor(r) }} />{r}</span>)}
      </div>
    </div>
  );
}

export function RatingLine({ ep, cp }: { ep: EpisodesResponse; cp: ChangepointsResponse }) {
  const [ref, width] = useWidth<HTMLDivElement>();
  const eps = flatten(ep.seasons);
  const H = 190;
  const pad = { l: 30, r: 10, t: 14, b: 22 };
  const lo = Math.floor(Math.min(...eps.map((e) => e.rating), ...(cp.segments || []).map((s) => s.mean)) - 0.3);
  const hi = Math.min(10, Math.ceil(Math.max(...eps.map((e) => e.rating)) + 0.2));
  const W = Math.max(280, width);
  const x = (i: number) => pad.l + (eps.length > 1 ? (i / (eps.length - 1)) * (W - pad.l - pad.r) : 0);
  const y = (r: number) => pad.t + ((hi - r) / Math.max(0.5, hi - lo)) * (H - pad.t - pad.b);
  const seasonStarts = eps.filter((e, i) => i > 0 && e.season !== eps[i - 1].season);
  return (
    <div className="line" ref={ref}>
      <svg id="ratingline" width={W} height={H} role="img" aria-label={`Ratings in air order with quality shifts: ${cp.summary}`}>
        {[lo, (lo + hi) / 2, hi].map((r) => (
          <g key={r}>
            <line x1={pad.l} x2={W - pad.r} y1={y(r)} y2={y(r)} className="grid" />
            <text x={pad.l - 6} y={y(r) + 4} textAnchor="end" className="axis">{r.toFixed(1)}</text>
          </g>
        ))}
        {seasonStarts.map((e) => <line key={e.index} x1={x(e.index - 0.5)} x2={x(e.index - 0.5)} y1={pad.t} y2={H - pad.b} className="season" />)}
        <polyline points={eps.map((e) => `${x(e.index)},${y(e.rating)}`).join(' ')} className="rl" />
        {eps.map((e) => <circle key={e.id} cx={x(e.index)} cy={y(e.rating)} r={2.2} fill={ratingColor(e.rating)}><title>{`${epLabel(e.season, e.episode)} · ${e.title} · ${e.rating.toFixed(1)}`}</title></circle>)}
        {(cp.segments || []).map((s) => <line key={s.start} x1={x(s.start)} x2={x(s.end - 1)} y1={y(s.mean)} y2={y(s.mean)} className="seg" />)}
        {(cp.shifts || []).map((s) => (
          <g key={s.index} className={'shift ' + s.direction}>
            <line x1={x(s.index - 0.5)} x2={x(s.index - 0.5)} y1={pad.t - 4} y2={H - pad.b} />
            {/* labels near the right edge sit on the left of the marker so they aren't clipped */}
            <text x={x(s.index - 0.5) + (x(s.index) > W - 90 ? -4 : 4)} y={pad.t + 6} textAnchor={x(s.index) > W - 90 ? 'end' : 'start'}>
              {epLabel(s.season, s.episode)} {s.direction === 'drop' ? '▼' : '▲'}{Math.abs(s.delta).toFixed(1)}
            </text>
          </g>
        ))}
        <text x={W - pad.r} y={H - 4} textAnchor="end" className="axis">air order →</text>
      </svg>
    </div>
  );
}
