/**
 * Typed local-first storage on IndexedDB.
 *
 * Stores (one record per entity so Phase 2 sync can do last-write-wins per record):
 *   meta     id -> Meta                  (stars, like, watched, note)
 *   titles   id -> Title                 (custom titles the user added)
 *   kv       key -> value                ('order', 'removed', 'posterMode')
 *   posters  id -> PosterEntry           (TMDB match + poster cache, incl. the user's own picks)
 *   recs     key -> RecCacheEntry        (TMDB recommendations per seed)
 *   hidden   key -> true                 ("not interested")
 */
import type { Meta, PosterEntry, PosterMode, RankState, RecCacheEntry, Title } from '../types';
import { emptyState } from '../types';

export const DB_NAME = 'reelrank';
export const DB_VERSION = 1;
const STORES = ['meta', 'titles', 'kv', 'posters', 'recs', 'hidden'] as const;
export type StoreName = (typeof STORES)[number];

export interface Snapshot {
  state: RankState;
  posters: Record<string, PosterEntry>;
  recs: Record<string, RecCacheEntry>;
  hidden: string[];
  posterMode: PosterMode;
}

const req = <T>(r: IDBRequest<T>): Promise<T> =>
  new Promise((resolve, reject) => {
    r.onsuccess = () => resolve(r.result);
    r.onerror = () => reject(r.error);
  });

const done = (tx: IDBTransaction): Promise<void> =>
  new Promise((resolve, reject) => {
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
    tx.onabort = () => reject(tx.error || new Error('transaction aborted'));
  });

export function openDb(name = DB_NAME, idb: IDBFactory = indexedDB): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const r = idb.open(name, DB_VERSION);
    r.onupgradeneeded = () => {
      const db = r.result;
      for (const s of STORES) if (!db.objectStoreNames.contains(s)) db.createObjectStore(s);
    };
    r.onsuccess = () => resolve(r.result);
    r.onerror = () => reject(r.error);
  });
}

async function readAll<T>(db: IDBDatabase, store: StoreName): Promise<Record<string, T>> {
  const tx = db.transaction(store, 'readonly');
  const os = tx.objectStore(store);
  const [keys, values] = await Promise.all([req(os.getAllKeys()), req(os.getAll())]);
  const out: Record<string, T> = {};
  keys.forEach((k, i) => (out[String(k)] = values[i] as T));
  return out;
}

const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);

export class Repository {
  constructor(private db: IDBDatabase) {}

  static async open(name = DB_NAME, idb?: IDBFactory): Promise<Repository> {
    return new Repository(await openDb(name, idb));
  }

  close(): void {
    this.db.close();
  }

  async load(): Promise<Snapshot> {
    const [meta, titles, kv, posters, recs, hidden] = await Promise.all([
      readAll<Meta>(this.db, 'meta'),
      readAll<Title>(this.db, 'titles'),
      readAll<unknown>(this.db, 'kv'),
      readAll<PosterEntry>(this.db, 'posters'),
      readAll<RecCacheEntry>(this.db, 'recs'),
      readAll<boolean>(this.db, 'hidden'),
    ]);
    const state = emptyState();
    state.m = meta;
    state.custom = Object.values(titles);
    if (Array.isArray(kv.customOrder)) {
      const pos = new Map((kv.customOrder as string[]).map((id, i) => [id, i]));
      state.custom.sort((a, b) => (pos.get(a.id) ?? 1e9) - (pos.get(b.id) ?? 1e9));
    }
    state.order = Array.isArray(kv.order) ? (kv.order as string[]) : [];
    state.removed = Array.isArray(kv.removed) ? (kv.removed as string[]) : [];
    return { state, posters, recs, hidden: Object.keys(hidden), posterMode: kv.posterMode === 'drawn' ? 'drawn' : 'real' };
  }

  /** Write only what changed between two states, in one transaction. */
  async saveState(prev: RankState, next: RankState): Promise<void> {
    const tx = this.db.transaction(['meta', 'titles', 'kv'], 'readwrite');
    const meta = tx.objectStore('meta');
    const titles = tx.objectStore('titles');
    const kv = tx.objectStore('kv');
    for (const id of new Set([...Object.keys(prev.m), ...Object.keys(next.m)])) {
      if (!next.m[id]) meta.delete(id);
      else if (!same(prev.m[id], next.m[id])) meta.put(next.m[id], id);
    }
    const before = new Map(prev.custom.map((c) => [c.id, c]));
    const after = new Map(next.custom.map((c) => [c.id, c]));
    for (const [id, c] of after) if (!same(before.get(id), c)) titles.put(c, id);
    for (const id of before.keys()) if (!after.has(id)) titles.delete(id);
    if (!same(prev.custom.map((c) => c.id), next.custom.map((c) => c.id))) kv.put(next.custom.map((c) => c.id), 'customOrder');
    if (!same(prev.order, next.order)) kv.put(next.order, 'order');
    if (!same(prev.removed, next.removed)) kv.put(next.removed, 'removed');
    await done(tx);
  }

  /** Replace everything (used by "Import from v1"). */
  async replaceAll(s: Snapshot): Promise<void> {
    const tx = this.db.transaction([...STORES], 'readwrite');
    for (const name of STORES) tx.objectStore(name).clear();
    for (const [id, m] of Object.entries(s.state.m)) tx.objectStore('meta').put(m, id);
    for (const c of s.state.custom) tx.objectStore('titles').put(c, c.id);
    const kv = tx.objectStore('kv');
    kv.put(s.state.custom.map((c) => c.id), 'customOrder');
    kv.put(s.state.order, 'order');
    kv.put(s.state.removed, 'removed');
    kv.put(s.posterMode, 'posterMode');
    for (const [id, p] of Object.entries(s.posters)) tx.objectStore('posters').put(p, id);
    for (const [k, r] of Object.entries(s.recs)) tx.objectStore('recs').put(r, k);
    for (const k of s.hidden) tx.objectStore('hidden').put(true, k);
    await done(tx);
  }

  async putPoster(id: string, e: PosterEntry): Promise<void> {
    const tx = this.db.transaction('posters', 'readwrite');
    tx.objectStore('posters').put(e, id);
    await done(tx);
  }

  async putPosters(entries: Record<string, PosterEntry>): Promise<void> {
    const tx = this.db.transaction('posters', 'readwrite');
    for (const [id, e] of Object.entries(entries)) tx.objectStore('posters').put(e, id);
    await done(tx);
  }

  async deletePosters(ids: string[]): Promise<void> {
    const tx = this.db.transaction('posters', 'readwrite');
    for (const id of ids) tx.objectStore('posters').delete(id);
    await done(tx);
  }

  async putRecs(key: string, e: RecCacheEntry, keep = 60): Promise<void> {
    const all = await readAll<RecCacheEntry>(this.db, 'recs');
    all[key] = e;
    const stale = Object.keys(all)
      .sort((a, b) => all[b].at - all[a].at)
      .slice(keep);
    const tx = this.db.transaction('recs', 'readwrite');
    tx.objectStore('recs').put(e, key);
    for (const k of stale) tx.objectStore('recs').delete(k);
    await done(tx);
  }

  async addHidden(key: string): Promise<void> {
    const tx = this.db.transaction('hidden', 'readwrite');
    tx.objectStore('hidden').put(true, key);
    await done(tx);
  }

  async setPosterMode(mode: PosterMode): Promise<void> {
    const tx = this.db.transaction('kv', 'readwrite');
    tx.objectStore('kv').put(mode, 'posterMode');
    await done(tx);
  }
}
