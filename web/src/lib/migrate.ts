/**
 * "Import from v1": turn a reelrank-export.json (made by legacy/index.html's Export JSON button) into a v2 snapshot.
 * Also accepts a bare v1 state object ({v, m, order, custom, removed}) for hand-made backups.
 * Anything malformed is dropped record by record instead of failing the whole import.
 */
import type { Snapshot } from './storage/repository';
import type { DuelRecord, Meta, PosterEntry, RankState, RecCacheEntry, Title } from './types';
import { emptyState } from './types';

export class ImportError extends Error {}

const isObj = (x: unknown): x is Record<string, unknown> => !!x && typeof x === 'object' && !Array.isArray(x);
const str = (x: unknown): x is string => typeof x === 'string' && x.length > 0;

function cleanMeta(x: unknown): Meta | null {
  if (!isObj(x)) return null;
  const m: Meta = {};
  const r = Number(x.r);
  if (Number.isInteger(r) && r >= 1 && r <= 10) m.r = r;
  if (x.l === true) m.l = true;
  if (x.w === true) m.w = true;
  if (str(x.n)) m.n = x.n.slice(0, 2000);
  return Object.keys(m).length ? m : null;
}

function cleanTitle(x: unknown): Title | null {
  if (!isObj(x) || !str(x.id) || !str(x.t)) return null;
  const y = Number(x.y);
  const t: Title = { id: x.id, t: x.t, y: Number.isInteger(y) && y > 1800 && y < 2200 ? y : null, d: typeof x.d === 'string' ? x.d : '' };
  if (x.k === 'tv') t.k = 'tv';
  if (Number.isInteger(x.tm)) t.tm = x.tm as number;
  return t;
}

export function migrateState(raw: unknown): RankState {
  if (!isObj(raw) || !isObj(raw.m) || !Array.isArray(raw.order)) throw new ImportError('This is not a Reel Rank v1 ranking.');
  const s = emptyState();
  for (const [id, v] of Object.entries(raw.m)) {
    const m = cleanMeta(v);
    if (m) s.m[id] = m;
  }
  const seenIds = new Set<string>();
  for (const c of Array.isArray(raw.custom) ? raw.custom : []) {
    const t = cleanTitle(c);
    if (t && !seenIds.has(t.id)) {
      seenIds.add(t.id);
      s.custom.push(t);
    }
  }
  s.removed = [...new Set((Array.isArray(raw.removed) ? raw.removed : []).filter(str))];
  s.order = [...new Set(raw.order.filter(str))];
  return s;
}

function migratePosters(data: Record<string, unknown>): Record<string, PosterEntry> {
  const out: Record<string, PosterEntry> = {};
  const tmdb = data['reelrank-tmdb-v1'];
  if (isObj(tmdb)) {
    for (const [id, v] of Object.entries(tmdb)) if (isObj(v)) out[id] = v as PosterEntry;
  }
  // posters hand-picked in the Wikipedia era (v1 before TMDB) carry over as pins, like v1 itself did
  const wiki = data['reelrank-posters-v1'];
  if (isObj(wiki)) {
    for (const [id, v] of Object.entries(wiki)) {
      if (isObj(v) && v.pinned && !out[id]) out[id] = { pin: str(v.src) ? v.src : 'drawn', lock: true };
    }
  }
  return out;
}

export function migrateV1Export(json: unknown): Snapshot {
  if (isObj(json) && json.format === 'reelrank-export') {
    const version = Number(json.version);
    if (version !== 1) throw new ImportError(`Unsupported export version ${String(json.version)}.`);
    if (!isObj(json.data)) throw new ImportError('The export has no data.');
    const data = json.data;
    const recs: Record<string, RecCacheEntry> = {};
    if (isObj(data['reelrank-recs-v1'])) {
      for (const [k, v] of Object.entries(data['reelrank-recs-v1'])) {
        if (isObj(v) && typeof v.at === 'number' && Array.isArray(v.r)) recs[k] = v as unknown as RecCacheEntry;
      }
    }
    const hidden = Array.isArray(data['reelrank-hidden-v1']) ? (data['reelrank-hidden-v1'] as unknown[]).filter(str) : [];
    const duels: DuelRecord[] = [];
    for (const d of Array.isArray(data['reelrank-duels-v2']) ? data['reelrank-duels-v2'] : []) {
      if (isObj(d) && str(d.id) && str(d.w) && str(d.l) && d.w !== d.l && typeof d.at === 'number') {
        duels.push({ id: d.id, w: d.w, l: d.l, at: d.at, derived: d.derived === true, source: d.derived === true ? 'derived' : 'duel' });
      }
    }
    return {
      duels,
      state: migrateState(data['reelrank-v1']),
      posters: migratePosters(data),
      recs,
      hidden,
      posterMode: data['reelrank-poster-mode'] === 'drawn' ? 'drawn' : 'real',
    };
  }
  // a bare v1 state object
  return { state: migrateState(json), posters: {}, recs: {}, hidden: [], posterMode: 'real' };
}

export function parseImportFile(text: string): Snapshot {
  let json: unknown;
  try {
    json = JSON.parse(text);
  } catch {
    throw new ImportError("That file isn't valid JSON.");
  }
  return migrateV1Export(json);
}
