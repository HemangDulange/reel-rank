import { useState } from 'react';
import { kindOf, starText, stars } from '../lib/ranking';
import type { Title } from '../lib/types';
import { useStore } from '../lib/useStore';
import { Poster } from './Poster';

export function decades(list: Title[]): number[] {
  return [...new Set(list.map((f) => (f.y ? Math.floor(f.y / 10) * 10 : 0)).filter(Boolean))].sort((a, b) => a - b);
}

export function FilmsView({ open, add }: { open: (id: string) => void; add: () => void }) {
  const s = useStore();
  const [q, setQ] = useState('');
  const [kd, setKd] = useState('all');
  const [show, setShow] = useState('all');
  const [dec, setDec] = useState('all');
  const [sort, setSort] = useState('rank');
  const decs = decades(s.idx.list);
  const decSel = dec !== 'all' && !decs.includes(+dec) ? 'all' : dec;
  const ql = q.trim().toLowerCase();
  const fs = s.idx.list.filter((f) => {
    const m = s.meta(f.id);
    const r = s.rankOf(f.id) >= 0;
    if (ql && !(f.t.toLowerCase().includes(ql) || (f.d || '').toLowerCase().includes(ql))) return false;
    if (decSel !== 'all' && Math.floor((f.y || 0) / 10) * 10 !== +decSel) return false;
    if (kd !== 'all' && kindOf(f) !== kd) return false;
    const seen = m.w || m.r || r;
    return show === 'all' || (show === 'seen' && seen) || (show === 'unseen' && !seen) || (show === 'liked' && m.l) || (show === 'ranked' && r) || (show === 'unranked' && !r);
  });
  const rk = (f: Title) => {
    const i = s.rankNo(f.id);
    return i < 0 ? 1e6 : i;
  };
  const R = (f: Title) => s.meta(f.id).r || 0;
  const cmp: Record<string, (a: Title, b: Title) => number> = {
    rank: (a, b) => rk(a) - rk(b) || R(b) - R(a) || a.t.localeCompare(b.t),
    rating: (a, b) => R(b) - R(a) || rk(a) - rk(b),
    new: (a, b) => (b.y || 0) - (a.y || 0),
    old: (a, b) => (a.y || 9999) - (b.y || 9999),
    title: (a, b) => a.t.localeCompare(b.t),
  };
  fs.sort(cmp[sort]);
  return (
    <section className="view" id="v-films">
      <div className="tools">
        <label>Search<input id="q" type="search" placeholder="Title or director" autoComplete="off" value={q} onChange={(e) => setQ(e.target.value)} /></label>
        <label>Type<select id="fKind" value={kd} onChange={(e) => setKd(e.target.value)}><option value="all">Films and TV</option><option value="movie">Films</option><option value="tv">TV shows</option></select></label>
        <label>Show<select id="fShow" value={show} onChange={(e) => setShow(e.target.value)}><option value="all">All films</option><option value="seen">Watched</option><option value="unseen">Not watched</option><option value="liked">Liked</option><option value="ranked">Ranked</option><option value="unranked">Not ranked yet</option></select></label>
        <label>Decade<select id="fDec" value={decSel} onChange={(e) => setDec(e.target.value)}><option value="all">Any decade</option>{decs.map((d) => <option key={d} value={d}>{d}s</option>)}</select></label>
        <label>Sort by<select id="fSort" value={sort} onChange={(e) => setSort(e.target.value)}><option value="rank">My ranking</option><option value="rating">My rating</option><option value="new">Newest first</option><option value="old">Oldest first</option><option value="title">Title A–Z</option></select></label>
        <button className="btn pri" id="addBtn" onClick={add}>Add a film</button>
      </div>
      <div className="wall" id="wall">
        {fs.length ? fs.map((f) => {
          const m = s.meta(f.id);
          const i = s.rankNo(f.id);
          return (
            <div className="card" key={f.id}>
              <button data-open={f.id} aria-label={`${f.t}, ${f.y || ''}`} onClick={() => open(f.id)}>
                <Poster f={f} />
                {i >= 0 && <span className="badge">{kindOf(f) === 'tv' ? 'TV ' : ''}#{i + 1}</span>}
              </button>
              <div className="meta">
                <span className="stars" aria-label={starText(m.r)}>{stars(m.r)}</span>
                <span>
                  {m.l && <span className="heart" aria-label="liked">♥</span>}
                  {(m.w || m.r || i >= 0) && !m.r && !m.l && <span className="dim">watched</span>}
                </span>
              </div>
            </div>
          );
        }) : <p className="empty" style={{ gridColumn: '1/-1' }}>Nothing matches. Clear the search or change the filters.</p>}
      </div>
    </section>
  );
}
