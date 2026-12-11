/**
 * The one TMDB client. It never talks to TMDB directly: every call goes to the backend proxy at /api/tmdb/*,
 * which holds the API key (Phase 2). In dev without a backend, and in tests, a mock adapter answers instead.
 *
 * Requests are queued: at most 4 at once and 180 per rolling minute; background lookups stop at 150
 * so the user's own clicks (search, picker, lists) always get through.
 */
import type { Kind, TmdbItem } from './types';
import { mockAdapter } from './tmdbMock';

export type Params = Record<string, string | number | undefined>;
export interface TmdbAdapter {
  get(path: string, params: Params): Promise<any>;
}

export class HttpError extends Error {
  constructor(public status: number, message?: string) {
    super(message || `HTTP ${status}`);
  }
}

const API_BASE: string = (import.meta.env.VITE_API_BASE as string | undefined) ?? '';

export const httpAdapter: TmdbAdapter = {
  async get(path, params) {
    const qs = new URLSearchParams();
    for (const [k, v] of Object.entries(params)) if (v !== undefined && v !== '') qs.set(k, String(v));
    const ctl = new AbortController();
    const kill = setTimeout(() => ctl.abort(), 15000);
    try {
      const r = await fetch(`${API_BASE}/api/tmdb/${path}?${qs}`, { signal: ctl.signal });
      if (!r.ok) {
        let msg = '';
        try {
          msg = (await r.json()).detail || '';
        } catch {
          /* not json */
        }
        throw new HttpError(r.status, msg);
      }
      return await r.json();
    } finally {
      clearTimeout(kill);
    }
  },
};

const useMock = import.meta.env.MODE === 'test' || import.meta.env.VITE_TMDB_MOCK === '1';
let adapter: TmdbAdapter = useMock ? mockAdapter : httpAdapter;
export const setAdapter = (a: TmdbAdapter): void => {
  adapter = a;
};
export const usingMock = (): boolean => adapter === mockAdapter;

/* ---------------- request queue ---------------- */
interface Job {
  path: string;
  params: Params;
  urgent: boolean;
  resolve: (v: any) => void;
  reject: (e: unknown) => void;
}
const Q = { live: 0, line: [] as Job[], stamps: [] as number[], timer: 0 as ReturnType<typeof setTimeout> | 0, sent: 0 };
export const queueStats = () => ({ live: Q.live, waiting: Q.line.length, sent: Q.sent });

export function tmdb(path: string, params: Params = {}, urgent = false): Promise<any> {
  return new Promise((resolve, reject) => {
    const job = { path, params: { language: 'en-US', ...params }, urgent, resolve, reject };
    if (urgent) Q.line.unshift(job);
    else Q.line.push(job);
    pump();
  });
}

function pump(): void {
  const now = Date.now();
  Q.stamps = Q.stamps.filter((t) => now - t < 60000);
  while (Q.live < 4 && Q.line.length) {
    if (typeof navigator !== 'undefined' && navigator.onLine === false) {
      Q.line.splice(0).forEach((j) => j.reject(new Error('offline')));
      return;
    }
    if (Q.stamps.length >= (Q.line[0].urgent ? 180 : 150)) {
      if (Q.timer) clearTimeout(Q.timer);
      Q.timer = setTimeout(pump, 60000 - (now - Q.stamps[0]) + 50);
      return;
    }
    const job = Q.line.shift()!;
    Q.live++;
    Q.sent++;
    Q.stamps.push(Date.now());
    Promise.resolve()
      .then(() => adapter.get(job.path, job.params))
      .then(job.resolve, job.reject)
      .finally(() => {
        Q.live--;
        pump();
      });
  }
}

/* ---------------- shaping results ---------------- */
export const IMG = 'https://image.tmdb.org/t/p/';
export const yearOf = (d: unknown): number | null => {
  const n = parseInt(String(d || '').slice(0, 4), 10);
  return n >= 1870 && n <= 2100 ? n : null;
};

export function compact(r: any, k?: Kind): TmdbItem {
  const kind: Kind = r.media_type === 'tv' || r.media_type === 'movie' ? r.media_type : k === 'tv' ? 'tv' : 'movie';
  return {
    tm: r.id,
    k: kind,
    t: (kind === 'tv' ? r.name || r.original_name : r.title || r.original_title) || '',
    y: yearOf(kind === 'tv' ? r.first_air_date : r.release_date),
    pp: r.poster_path || null,
    ov: typeof r.overview === 'string' ? r.overview : undefined,
    g: r.genre_ids || (r.genres || []).map((x: { id: number }) => x.id),
    va: r.vote_average || 0,
    vc: r.vote_count || 0,
  };
}

export const normT = (s: unknown): string =>
  String(s || '')
    .toLowerCase()
    .normalize('NFKD')
    .replace(/[^a-z0-9]/g, '');

/** Best search result for a title: exact title and same year win; a year off by one still counts. */
export function pickMatch(results: any[], f: { t: string; y: number | null }, k: Kind): TmdbItem | null {
  let best: TmdbItem | null = null;
  let bs = 0;
  results.forEach((r, i) => {
    const c = compact(r, k);
    const a = normT(f.t);
    const b = normT(c.t);
    const o = normT(r.original_title || r.original_name);
    let s = a && (a === b || a === o) ? 4 : a && b && (b.startsWith(a) || a.startsWith(b)) ? 1 : 0;
    if (f.y && c.y) {
      const d = Math.abs(f.y - c.y);
      s += d === 0 ? 3 : d === 1 ? 2 : d > 2 ? -2 : 0;
    }
    s -= i * 0.05;
    if (s > bs) {
      bs = s;
      best = c;
    }
  });
  return best;
}

/** Find a title on TMDB: by id when known, else search with the year, then without it. */
export async function lookupTitle(f: { t: string; y: number | null; k?: string; tm?: number }): Promise<TmdbItem | null> {
  const k: Kind = f.k === 'tv' ? 'tv' : 'movie';
  if (f.tm) return compact(await tmdb(`${k}/${f.tm}`), k);
  const path = 'search/' + k;
  const yk = k === 'tv' ? 'first_air_date_year' : 'primary_release_year';
  let m: TmdbItem | null = null;
  if (f.y) m = pickMatch((await tmdb(path, { query: f.t, [yk]: f.y, include_adult: 'false' })).results || [], f, k);
  if (!m) m = pickMatch((await tmdb(path, { query: f.t, include_adult: 'false' })).results || [], f, k);
  return m;
}
