export type Kind = 'movie' | 'tv';

/** A title on the user's list. Built-in titles come from FILMS; added ones live in `custom`. */
export interface Title {
  id: string;
  t: string;
  y: number | null;
  d: string;
  k?: 'tv';
  tm?: number;
}

/** Per-title user data: r = rating in half stars (1..10), l = liked, w = watched, n = note. */
export interface Meta {
  r?: number;
  l?: boolean;
  w?: boolean;
  n?: string;
}

/** The ranking state. Same shape as v1's `P` object so v1 exports import losslessly. */
export interface RankState {
  v: 1;
  m: Record<string, Meta>;
  order: string[];
  custom: Title[];
  removed: string[];
}

/** TMDB data cached per title id. lock = the user's own pick, pin = 'drawn' or an image URL override. */
export interface PosterEntry {
  tm?: number;
  k?: Kind;
  pp?: string | null;
  ov?: string;
  g?: number[];
  va?: number;
  none?: boolean;
  at?: number;
  lock?: boolean;
  pin?: string;
}

/** A compact TMDB search / list / recommendation result. */
export interface TmdbItem {
  tm: number;
  k: Kind;
  t: string;
  y: number | null;
  pp: string | null;
  ov?: string;
  g: number[];
  va: number;
  vc: number;
}

export interface RecCacheEntry {
  at: number;
  r: TmdbItem[];
}

export type PosterMode = 'real' | 'drawn';

export const emptyState = (): RankState => ({ v: 1, m: {}, order: [], custom: [], removed: [] });

/** One answered comparison: w was preferred over l. Derived duels are implied by an imported ranking. */
export interface DuelRecord {
  id: string;
  w: string;
  l: string;
  at: number;
  derived?: boolean;
  source?: 'duel' | 'derived' | 'stars' | 'letterboxd';
}

export type Entity = 'meta' | 'title' | 'kv' | 'poster' | 'hidden' | 'duel';

/** A record change exchanged with the backend (/api/sync). */
export interface Change {
  entity: Entity;
  key: string;
  value: unknown;
  deleted: boolean;
  updated_at: number;
}

/** When and by which client a record was last written. */
export interface Stamp {
  t: number;
  c: string;
}
