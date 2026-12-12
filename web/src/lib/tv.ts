/** Client for the backend's IMDb-powered TV deep-dive (/api/tv/*). */
import { API_BASE } from './sync';

export interface Episode {
  episode: number;
  id: string;
  title: string;
  rating: number;
  votes: number;
}
export interface Season {
  season: number;
  episodes: Episode[];
}
export interface EpisodesResponse {
  imdb_id: string;
  title: string;
  start_year: number | null;
  end_year: number | null;
  episodes: number;
  seasons: Season[];
}
export interface Shift {
  index: number;
  season: number;
  episode: number;
  before: number;
  after: number;
  delta: number;
  effect: number;
  direction: 'rise' | 'drop';
}
export interface ChangepointsResponse {
  imdb_id: string;
  title: string;
  enough: boolean;
  n?: number;
  mean?: number;
  sd?: number;
  consistency?: number;
  segments?: { start: number; end: number; mean: number; from: string; to: string }[];
  shifts?: Shift[];
  summary: string;
}
export interface LeaderRow {
  imdb_id: string;
  title: string;
  episodes: number;
  mean: number;
  sd: number;
  consistency: number;
  peak: number;
  decline: number;
  shifts: number;
  total_votes: number;
  summary: string;
}

export class TvError extends Error {
  constructor(public status: number, message: string) {
    super(message);
  }
}

async function get<T>(path: string): Promise<T> {
  let r: Response;
  try {
    r = await fetch(`${API_BASE}/api/tv/${path}`, { signal: AbortSignal.timeout(20000) });
  } catch {
    throw new TvError(0, navigator.onLine === false ? "You're offline. The deep dive needs the Reel Rank server." : "Couldn't reach the Reel Rank server. The deep dive needs the backend running (make dev).");
  }
  if (!r.ok) {
    let msg = '';
    try {
      msg = (await r.json()).detail;
    } catch {
      /* not json */
    }
    throw new TvError(r.status, msg || `The server answered ${r.status}.`);
  }
  return r.json();
}

export const tvApi = {
  resolve: (tmdbId: number) => get<{ imdb_id: string }>(`resolve?tmdb_id=${tmdbId}`),
  episodes: (imdb: string) => get<EpisodesResponse>(`${imdb}/episodes`),
  changepoints: (imdb: string) => get<ChangepointsResponse>(`${imdb}/changepoints`),
  leaderboard: (metric: 'consistency' | 'peak' | 'decline', minVotes = 50000) => get<{ shows: LeaderRow[] }>(`leaderboard?metric=${metric}&min_votes=${minVotes}&limit=25`),
};

/** Colour for an episode rating: rose below 6, through gold around 7.5, to mint at 9+ (v1's palette). */
export function ratingColor(r: number): string {
  const stops: [number, [number, number, number]][] = [
    [5, [179, 38, 30]], [6.5, [255, 125, 156]], [7.5, [255, 201, 74]], [8.5, [143, 227, 200]], [9.5, [64, 196, 160]],
  ];
  if (r <= stops[0][0]) return `rgb(${stops[0][1].join(',')})`;
  for (let i = 1; i < stops.length; i++) {
    const [x1, c1] = stops[i];
    const [x0, c0] = stops[i - 1];
    if (r <= x1) {
      const t = (r - x0) / (x1 - x0);
      return `rgb(${c0.map((c, k) => Math.round(c + (c1[k] - c) * t)).join(',')})`;
    }
  }
  return `rgb(${stops[stops.length - 1][1].join(',')})`;
}

export const epLabel = (s: number, e: number) => `S${String(s).padStart(2, '0')}E${String(e).padStart(2, '0')}`;

/** Episodes in air order with their running index (matches the changepoint indices from the API). */
export function flatten(seasons: Season[]): (Episode & { season: number; index: number })[] {
  const out: (Episode & { season: number; index: number })[] = [];
  for (const s of seasons) for (const e of s.episodes) out.push({ ...e, season: s.season, index: out.length });
  return out;
}
