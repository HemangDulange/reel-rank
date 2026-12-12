/** Letterboxd import and taste match: talks to the backend (/api/import/letterboxd, /api/taste). */
import { API_BASE } from './sync';
import type { Kind } from './types';

export interface LbFilm {
  name: string;
  year: number | null;
  uri: string;
  rating: number | null; // Letterboxd stars 0.5–5
  liked: boolean;
  watched: boolean;
  watched_date: string;
}
export interface LbCandidate {
  tmdb_id: number;
  title: string;
  original_title: string;
  year: number | null;
  poster_path: string | null;
  score: number;
}
export interface LbMatch {
  film: LbFilm;
  best: LbCandidate | null;
  confidence: number;
  needs_review: boolean;
  alternatives: LbCandidate[];
}
export interface LbImport {
  tmdb: boolean;
  message: string | null;
  stats: { films: number; rated: number; liked: number; matched: number; review: number };
  films: LbMatch[];
}
/** What the user picked for one row: a TMDB candidate, the row as typed (no TMDB match), or skip. */
export type LbChoice = { kind: 'tmdb'; c: LbCandidate } | { kind: 'typed' } | { kind: 'skip' };

export interface LbApply {
  t: string;
  y: number | null;
  tm?: number;
  pp?: string | null;
  r?: number; // half stars 1–10 (the app's scale)
  l: boolean;
  w: boolean;
}

type Fetch = typeof fetch;

export class LbError extends Error {}

async function toBase64(f: File): Promise<string> {
  const ab: ArrayBuffer = typeof f.arrayBuffer === 'function'
    ? await f.arrayBuffer()
    : await new Promise((res, rej) => {
      const r = new FileReader(); // older engines (and jsdom) without Blob.arrayBuffer
      r.onload = () => res(r.result as ArrayBuffer);
      r.onerror = () => rej(r.error);
      r.readAsArrayBuffer(f);
    });
  const buf = new Uint8Array(ab);
  let s = '';
  for (let i = 0; i < buf.length; i += 0x8000) s += String.fromCharCode(...buf.subarray(i, i + 0x8000));
  return btoa(s);
}

export async function importLetterboxd(files: File[], f: Fetch = fetch): Promise<LbImport> {
  const body: Record<string, string> = {};
  for (const file of files) body[file.webkitRelativePath || file.name] = await toBase64(file);
  let r: Response;
  try {
    r = await f(`${API_BASE}/api/import/letterboxd`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ files: body }), signal: AbortSignal.timeout(300_000) });
  } catch {
    throw new LbError("Couldn't reach the Reel Rank server. Letterboxd import needs it running (make dev).");
  }
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw new LbError(typeof j.detail === 'string' ? j.detail : `Import failed (${r.status}).`);
  return j as LbImport;
}

/** The default choice for a row: the best match when it's confident, the row as typed when nothing fits. */
export function defaultChoice(m: LbMatch): LbChoice {
  if (m.best && (!m.needs_review || m.confidence >= 0.5)) return { kind: 'tmdb', c: m.best };
  return { kind: 'typed' };
}

export function toApply(m: LbMatch, ch: LbChoice): LbApply | null {
  if (ch.kind === 'skip') return null;
  const base = { r: m.film.rating ? Math.round(m.film.rating * 2) : undefined, l: m.film.liked, w: true };
  if (ch.kind === 'typed') return { t: m.film.name.normalize('NFC'), y: m.film.year, ...base };
  return { t: ch.c.title, y: ch.c.year ?? m.film.year, tm: ch.c.tmdb_id, pp: ch.c.poster_path, ...base };
}

/**
 * Comparisons implied by star ratings (mirrors api/app/letterboxd.py): each title beats `perLevel` titles from each
 * of the next two lower rating levels, picked deterministically. O(n), so a 2,000-film history stays small.
 */
export function impliedComparisons(rated: [string, number][], perLevel = 2): [string, string][] {
  const levels = new Map<number, string[]>();
  for (const [id, r] of rated) levels.set(r, [...(levels.get(r) || []), id]);
  const order = [...levels.keys()].sort((a, b) => b - a);
  const out: [string, string][] = [];
  const cmp = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);
  order.forEach((lv, i) => {
    const winners = [...levels.get(lv)!].sort(cmp);
    for (const lower of order.slice(i + 1, i + 3)) {
      const losers = [...levels.get(lower)!].sort(cmp);
      winners.forEach((w, j) => {
        for (let k = 0; k < Math.min(perLevel, losers.length); k++) out.push([w, losers[(j + k) % losers.length]]);
      });
    }
  });
  return out;
}

/* ---------------- taste match ---------------- */
export interface ProfileFile {
  format: 'reelrank-profile';
  version: 1;
  name: string;
  exportedAt: string;
  titles: { id: string; t: string; y: number | null; k?: 'tv'; tm?: number; g?: number[] }[];
  ranking: Record<Kind, string[]>;
  ratings: Record<string, number>; // stars 0.5–5
  likes: string[];
  watched: string[];
}

export function parseProfile(text: string): ProfileFile {
  let j: unknown;
  try {
    j = JSON.parse(text);
  } catch {
    throw new LbError("That file isn't JSON.");
  }
  const p = j as ProfileFile;
  if (!p || p.format !== 'reelrank-profile' || !Array.isArray(p.titles) || typeof p.ranking !== 'object') {
    throw new LbError("That isn't a Reel Rank profile. Ask your friend for the file from Taste match → Export my profile.");
  }
  return p;
}

export interface TasteItem {
  key: string;
  id: string;
  title: string;
  year: number | null;
  you: number;
  them: number;
}
export interface TasteResult {
  compatibility: number | null;
  components: {
    ranking?: { tau: number; co_ranked: number; score: number };
    ratings?: { r: number; co_rated: number; score: number };
    genres?: { cosine: number; shared_genres: number; score: number };
  };
  shared_titles: number;
  both_love: TasteItem[];
  fight_about: TasteItem[];
  watch_together: { id: string; title: string; year: number | null; kind: Kind; tmdb_id: number | null; you: number; them: number }[];
  names: [string, string];
}

export async function tasteMatch(a: ProfileFile, b: ProfileFile, f: Fetch = fetch): Promise<TasteResult> {
  let r: Response;
  try {
    r = await f(`${API_BASE}/api/taste`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ a, b }), signal: AbortSignal.timeout(60_000) });
  } catch {
    throw new LbError("Couldn't reach the Reel Rank server. Taste match needs it running (make dev).");
  }
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw new LbError(typeof j.detail === 'string' ? j.detail : `Taste match failed (${r.status}).`);
  return j as TasteResult;
}

export function verdict(score: number | null): string {
  if (score == null) return 'Not enough titles in common yet';
  if (score >= 80) return 'Film soulmates';
  if (score >= 65) return 'Very compatible';
  if (score >= 50) return 'Get along fine';
  if (score >= 35) return 'Agree to disagree';
  return 'Opposite tastes';
}
