/**
 * v1's "For you": TMDB recommendations for the user's strongest titles, weighted by rank, stars and likes,
 * and by a genre taste profile. Pure functions; the store fetches the TMDB lists.
 */
import { kindIds, meta, type Index } from './ranking';
import type { Kind, PosterEntry, RankState, RecCacheEntry, TmdbItem } from './types';

export interface Seed {
  id: string;
  w: number;
  how: 'ranked' | 'rated' | 'liked';
}

export function seeds(state: RankState, idx: Index, posters: Record<string, PosterEntry>, max = 20): Seed[] {
  const out: Seed[] = [];
  for (const k of ['movie', 'tv'] as Kind[]) {
    const ids = kindIds(state, idx, k);
    const n = ids.length;
    ids.forEach((id, i) => {
      const m = meta(state, id);
      if (m.r && m.r <= 5) return; // ranked but disliked
      out.push({ id, w: 0.55 * (1 - i / Math.max(1, n)) + 0.35 * ((m.r || 6) / 10) + (m.l ? 0.1 : 0), how: 'ranked' });
    });
  }
  const ranked = new Set(state.order);
  for (const f of idx.list) {
    const m = meta(state, f.id);
    if (!ranked.has(f.id) && (m.r || 0) >= 8) out.push({ id: f.id, w: 0.3 + (m.r || 0) / 20 + (m.l ? 0.1 : 0), how: m.l ? 'liked' : 'rated' });
  }
  return out
    .filter((s) => posters[s.id]?.tm && !posters[s.id].none)
    .sort((a, b) => b.w - a.w)
    .slice(0, max);
}

export const recKey = (e: { k?: Kind; tm?: number }): string => `${e.k === 'tv' ? 'tv' : 'movie'}:${e.tm}`;

export interface Rec extends TmdbItem {
  id: string;
  score: number;
  why: string;
}

export function scoreRecs(opts: {
  seeds: Seed[];
  posters: Record<string, PosterEntry>;
  recs: Record<string, RecCacheEntry>;
  hidden: Set<string>;
  onList: (x: TmdbItem) => boolean;
  titleOf: (id: string) => string | undefined;
  idOf: (x: TmdbItem) => string;
  kind: 'all' | Kind;
  from: number;
  limit?: number;
}): Rec[] {
  const { seeds: S, posters } = opts;
  const gw: Record<number, number> = {};
  let gmax = 0;
  for (const s of S)
    for (const g of posters[s.id].g || []) {
      gw[g] = (gw[g] || 0) + s.w;
      gmax = Math.max(gmax, gw[g]);
    }
  const cand = new Map<string, { x: TmdbItem; s: number; by: { id: string; add: number; how: Seed['how'] }[] }>();
  for (const s of S) {
    const c = opts.recs[recKey(posters[s.id])];
    if (!c) continue;
    c.r.forEach((x, i) => {
      const key = x.k + ':' + x.tm;
      let o = cand.get(key);
      if (!o) cand.set(key, (o = { x, s: 0, by: [] }));
      const add = s.w * (1 - i / 25);
      o.s += add;
      o.by.push({ id: s.id, add, how: s.how });
    });
  }
  const items: Rec[] = [];
  for (const [key, o] of cand) {
    const x = o.x;
    if (opts.hidden.has(key) || (opts.kind !== 'all' && x.k !== opts.kind) || (opts.from && (!x.y || x.y < opts.from)) || opts.onList(x)) continue;
    const aff = gmax && x.g?.length ? x.g.reduce((a, g) => a + (gw[g] || 0) / gmax, 0) / x.g.length : 0.3;
    const q = x.vc >= 50 ? 0.6 + x.va / 25 : 0.5;
    o.by.sort((a, b) => b.add - a.add);
    const names = o.by.slice(0, 2).map((b) => opts.titleOf(b.id)).filter(Boolean);
    items.push({ ...x, id: opts.idOf(x), score: o.s * (0.6 + 0.8 * aff) * q, why: `Because you ${o.by[0].how} ${names.join(' and ')}` });
  }
  items.sort((a, b) => b.score - a.score);
  return items.slice(0, opts.limit ?? 48);
}
