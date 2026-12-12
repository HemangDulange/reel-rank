import { DEMO } from '../lib/demo';
import { DemoTvNote } from './DeepDive';
import { useEffect, useState } from 'react';
import { tvApi, TvError, type LeaderRow } from '../lib/tv';
import { DeepDive } from './DeepDive';

const METRICS = [
  { key: 'consistency', label: 'Most consistent', value: (r: LeaderRow) => r.consistency.toFixed(2), unit: 'consistency' },
  { key: 'peak', label: 'Highest peaks', value: (r: LeaderRow) => r.peak.toFixed(1), unit: 'best era' },
  { key: 'decline', label: 'Biggest drops', value: (r: LeaderRow) => '−' + r.decline.toFixed(1), unit: 'largest drop' },
] as const;

export function LeaderboardView() {
  return DEMO ? <section className="view" id="v-leaderboard"><h2>TV leaderboard</h2><DemoTvNote id="lbDemo" /></section> : <LeaderboardLive />;
}

function LeaderboardLive() {
  const [metric, setMetric] = useState<(typeof METRICS)[number]['key']>('consistency');
  const [rows, setRows] = useState<LeaderRow[] | null>(null);
  const [err, setErr] = useState('');
  const [open, setOpen] = useState<LeaderRow | null>(null);
  useEffect(() => {
    let live = true;
    setRows(null);
    setErr('');
    tvApi.leaderboard(metric).then(
      (r) => live && setRows(r.shows),
      (e) => live && setErr(e instanceof TvError ? e.message : 'Could not load the leaderboard.'),
    );
    return () => {
      live = false;
    };
  }, [metric]);
  const M = METRICS.find((m) => m.key === metric)!;
  return (
    <section className="view" id="v-leaderboard">
      <h2>TV leaderboard</h2>
      <p className="dim" style={{ margin: '4px 0 14px' }}>Shows with at least 20 rated episodes and 50,000 IMDb votes, ranked from their episode ratings. <a href="#stats">Back to stats</a></p>
      <div className="seg" role="group" aria-label="Leaderboard">
        {METRICS.map((m) => <button key={m.key} aria-pressed={metric === m.key} onClick={() => setMetric(m.key)}>{m.label}</button>)}
      </div>
      {err && <p className="empty" id="lbErr" style={{ marginTop: 14 }}>{err}</p>}
      {!rows && !err && <p className="dim" style={{ marginTop: 14 }}>Loading…</p>}
      {rows && (
        <ol className="lb" id="leaderboard">
          {rows.map((r, i) => (
            <li key={r.imdb_id}>
              <button className="lbrow" onClick={() => setOpen(r)} aria-label={`${r.title}: open the deep dive`}>
                <span className="num">{i + 1}</span>
                <span className="lbt"><b>{r.title}</b><span className="dim">{r.summary}</span></span>
                <span className="lbv"><b>{M.value(r)}</b><span className="dim">{M.unit}</span></span>
              </button>
            </li>
          ))}
        </ol>
      )}
      {open && (
        <div className="modal" id="ddModal" onClick={(e) => e.target === e.currentTarget && setOpen(null)}>
          <div className="sheet" role="dialog" aria-modal="true" aria-labelledby="ddTitle">
            <button className="x" aria-label="Close" onClick={() => setOpen(null)}>✕</button>
            <h2 id="ddTitle">{open.title}</h2>
            <DeepDive imdbId={open.imdb_id} />
          </div>
        </div>
      )}
    </section>
  );
}
