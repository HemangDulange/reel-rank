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
