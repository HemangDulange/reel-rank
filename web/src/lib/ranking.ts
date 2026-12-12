/**
 * Ranking maths, ported from v1. Everything here is pure: functions take the state and return new values.
 *
 * Films and TV shows have separate rankings that share one `order` array (filtered by kind).
 * A new title is placed by binary insertion: each duel halves the window [lo, hi) of the comparison pool.
 * If the title has a star rating, the pool is only the ranked titles of the same kind with the same stars,
 * so ratings do the coarse sorting and duels only order titles within a star bucket.
 */
import { FILMS } from '../data/catalog';
import type { DuelRecord, Kind, Meta, RankState, Title } from './types';

export const slug = (s: string): string =>
  s.toLowerCase().normalize('NFKD').replace(/[^\w]+/g, '-').replace(/^-|-$/g, '');

/** v1's id scheme: slug(title)-year, 'x' when the year is unknown, '-tv' suffix for shows. */
export const filmId = (t: string, y: number | null | undefined, k?: Kind | 'tv'): string =>
  slug(t) + '-' + (y || 'x') + (k === 'tv' ? '-tv' : '');

export const BASE: Title[] = FILMS.map(([t, y, d]) => ({ id: slug(t) + '-' + y, t, y, d }));

export const kindOf = (f: { k?: string } | undefined | null): Kind => (f && f.k === 'tv' ? 'tv' : 'movie');

export const kindWord = (k: Kind, n: number): string =>
  k === 'tv' ? (n === 1 ? 'show' : 'shows') : n === 1 ? 'film' : 'films';

export const stars = (r?: number): string => (r ? '★'.repeat(Math.floor(r / 2)) + (r % 2 ? '½' : '') : '');
export const starText = (r?: number): string => (r ? r / 2 + ' out of 5 stars' : 'not rated');

/** All titles on the list (built-in + custom, minus removed), with an id lookup. */
export interface Index {
  list: Title[];
  map: Map<string, Title>;
}

export function buildIndex(state: RankState, base: Title[] = BASE): Index {
  const gone = new Set(state.removed);
  const list = base.concat(state.custom).filter((f) => !gone.has(f.id));
  return { list, map: new Map(list.map((f) => [f.id, f])) };
}

export const meta = (state: RankState, id: string): Meta => state.m[id] || {};

/** Merge a patch into a title's meta, dropping falsy fields; an empty meta is removed. */
export function setMeta(state: RankState, id: string, patch: Meta): void {
  const m: Meta = { ...meta(state, id), ...patch };
  for (const k of Object.keys(m) as (keyof Meta)[]) if (!m[k]) delete m[k];
  if (Object.keys(m).length) state.m[id] = m;
  else delete state.m[id];
}

export const isSeen = (state: RankState, id: string): boolean => {
  const m = meta(state, id);
  return !!(m.w || m.r || state.order.includes(id));
};

export function kindIds(state: RankState, idx: Index, k: Kind): string[] {
  return state.order.filter((id) => kindOf(idx.map.get(id)) === k);
}

export function rankNo(state: RankState, idx: Index, id: string): number {
  const f = idx.map.get(id);
  return f ? kindIds(state, idx, kindOf(f)).indexOf(id) : -1;
}

/* ---------------- the duel ---------------- */

export interface Duel {
  cand: string;
  pool: string[];
  lo: number;
  hi: number;
  steps: number;
  seen: boolean;
  /** Model-guided galloping (see model/insertion.py): probe the predicted spot, then step outwards 1, 2, 4, … */
  g?: { phase: 'start' | 'up' | 'down'; s: number; step: number } | null;
}

/** The titles a candidate is compared with: same kind and, if it has stars, the same stars. */
export function poolFor(state: RankState, idx: Index, id: string): string[] {
  const k = kindOf(idx.map.get(id));
  const r = meta(state, id).r || 0;
  const same = kindIds(state, idx, k);
  return r ? same.filter((x) => (meta(state, x).r || 0) === r) : same;
}

export function startDuel(state: RankState, idx: Index, id: string, seen: boolean): Duel {
  const pool = poolFor(state, idx, id);
  return { cand: id, pool, lo: 0, hi: pool.length, steps: 0, seen };
}

export const duelDone = (d: Duel): boolean => !d.g && d.lo >= d.hi;
/** Index in the pool of the title the candidate is compared with next. */
export function duelMid(d: Duel): number {
  if (d.g) return d.g.phase === 'start' ? d.g.s : d.g.phase === 'up' ? d.hi - d.g.step : d.lo + d.g.step - 1;
  return (d.lo + d.hi) >> 1;
}
/** Picks still needed (worst case for binary search; a guess while galloping). */
export const duelLeft = (d: Duel): number => (d.g ? 2 : Math.ceil(Math.log2(d.hi - d.lo + 1)));

/** Switch a fresh duel to galloping from a predicted position in its pool. */
export function guideDuel(d: Duel, start: number): Duel {
  if (!d.pool.length || d.steps) return d;
  return { ...d, g: { phase: 'start', s: Math.min(Math.max(start, 0), d.pool.length - 1), step: 1 } };
}

/** Record one answer: candWins = the candidate beat the title it was just compared with. */
export function answerDuel(d: Duel, candWins: boolean): Duel {
  const j = duelMid(d);
  const steps = d.steps + 1;
  if (!d.g) return candWins ? { ...d, hi: j, steps } : { ...d, lo: j + 1, steps };
  let { lo, hi } = d;
  let g: Duel['g'] = { ...d.g };
  if (g.phase === 'start') {
    if (candWins) { hi = j; g = { ...g, phase: 'up', step: 1 }; } else { lo = j + 1; g = { ...g, phase: 'down', step: 1 }; }
  } else if (g.phase === 'up') {
    if (candWins) { hi = j; g = { ...g, step: g.step * 2 }; } else { lo = j + 1; g = null; }
  } else if (candWins) { hi = j; g = null; } else { lo = j + 1; g = { ...g, step: g.step * 2 }; }
  // stop galloping when the next probe would leave the window; binary search finishes the job
  if (g && g.phase === 'up' && hi - g.step < lo) g = null;
  if (g && g.phase === 'down' && lo + g.step - 1 >= hi) g = null;
  return { ...d, lo, hi, steps, g };
}

/** Index in `order` where the candidate goes once the duel is done. */
export function placeIndex(state: RankState, idx: Index, d: Duel): number {
  const { pool } = d;
  if (pool.length) {
    return d.lo < pool.length ? state.order.indexOf(pool[d.lo]) : state.order.indexOf(pool[pool.length - 1]) + 1;
  }
  const k = kindOf(idx.map.get(d.cand));
  const r = meta(state, d.cand).r || 0;
  const same = kindIds(state, idx, k);
  if (!same.length) return state.order.length;
  // no title shares its stars: it goes above the first title with fewer stars
  const below = r ? same.find((x) => (meta(state, x).r || 0) > 0 && (meta(state, x).r || 0) < r) : undefined;
  return below ? state.order.indexOf(below) : state.order.indexOf(same[same.length - 1]) + 1;
}

/** Insert the candidate (mutates the given draft). Returns its 1-based rank within its kind. */
export function insertCandidate(draft: RankState, idx: Index, d: Duel): number {
  const at = placeIndex(draft, idx, d);
  const k = kindOf(idx.map.get(d.cand));
  const no = draft.order.slice(0, at).filter((x) => kindOf(idx.map.get(x)) === k).length + 1;
  draft.order.splice(at, 0, d.cand);
  setMeta(draft, d.cand, { w: true });
  return no;
}

/** Next title to place: seen-but-unranked first, preferring the kind on screen. */
export function nextCandidate(state: RankState, idx: Index, skip: Set<string>, prefer: Kind): Title | null {
  const ranked = new Set(state.order);
  const pool = idx.list.filter((f) => !ranked.has(f.id) && !skip.has(f.id));
  const seen = pool.filter((f) => meta(state, f.id).w || meta(state, f.id).r);
  return (
    seen.find((f) => kindOf(f) === prefer) ||
    seen[0] ||
    pool.find((f) => kindOf(f) === prefer) ||
    pool[0] ||
    null
  );
}

/** Swap a title with its neighbour in the same-kind ranking. */
export function moveInKind(draft: RankState, idx: Index, id: string, delta: -1 | 1): boolean {
  const ids = kindIds(draft, idx, kindOf(idx.map.get(id)));
  const j = ids.indexOf(id);
  const other = ids[j + delta];
  if (j < 0 || !other) return false;
  const x = draft.order.indexOf(id);
  const y = draft.order.indexOf(other);
  draft.order[x] = other;
  draft.order[y] = id;
  return true;
}

/** Replace the same-kind slots of `order` with a new sequence (used by drag and drop). */
export function reorderKind(draft: RankState, idx: Index, k: Kind, ids: string[]): void {
  let j = 0;
  draft.order = draft.order.map((x) => (kindOf(idx.map.get(x)) === k ? ids[j++] : x));
}

/**
 * Rank items purely by duels, the way the app does: insert each one by binary search.
 * `prefer(a, b)` returns true when a should rank above b. Returns the final order and every duel asked.
 */
export function rankByDuels<T>(items: T[], prefer: (a: T, b: T) => boolean): { order: T[]; duels: [T, T][] } {
  const order: T[] = [];
  const duels: [T, T][] = [];
  for (const it of items) {
    let lo = 0;
    let hi = order.length;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      const wins = prefer(it, order[mid]);
      duels.push(wins ? [it, order[mid]] : [order[mid], it]);
      if (wins) hi = mid;
      else lo = mid + 1;
    }
    order.splice(lo, 0, it);
  }
  return { order, duels };
}

/**
 * Pairwise comparisons implied by an existing ranking (e.g. one imported from v1), flagged as derived.
 * Every title is paired with the titles 1, 2, 4, 8, … places below it in its own kind's ranking: O(n log n) pairs
 * that pin down the whole order (adjacent pairs alone already do) while giving the model comparisons at every scale.
 * Ids are deterministic, so deriving twice never duplicates.
 */
export function deriveDuels(state: RankState, idx: Index, at: number): DuelRecord[] {
  const out: DuelRecord[] = [];
  for (const k of ['movie', 'tv'] as const) {
    const ids = kindIds(state, idx, k);
    for (let i = 0; i < ids.length; i++) {
      for (let gap = 1; i + gap < ids.length; gap *= 2) {
        const w = ids[i];
        const l = ids[i + gap];
        out.push({ id: `derived:${w}>${l}`, w, l, at, derived: true, source: 'derived' });
      }
    }
  }
  return out;
}
