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
 *   duels    id -> DuelRecord            (every comparison answered, plus derived ones; the model's training data)
 *   outbox   "entity:key" -> Change      (pending changes for the backend; one per record, newest wins)
 *   stamps   "entity:key" -> Stamp       (when and by whom each record was last written, for last-write-wins)
 */
import type { Change, DuelRecord, Entity, Meta, PosterEntry, PosterMode, RankState, RecCacheEntry, Stamp, Title } from '../types';
import { emptyState } from '../types';

export const DB_NAME = 'reelrank';
export const DB_VERSION = 2;
const STORES = ['meta', 'titles', 'kv', 'posters', 'recs', 'hidden', 'duels', 'outbox', 'stamps'] as const;
const DATA_STORES = ['meta', 'titles', 'kv', 'posters', 'recs', 'hidden', 'duels'] as const;
/** kv keys that tie this database to a backend profile; they survive an import. */
const LINK_KEYS = ['profileId', 'clientId', 'cursor'] as const;
export type StoreName = (typeof STORES)[number];

export interface Snapshot {
  state: RankState;
  posters: Record<string, PosterEntry>;
  recs: Record<string, RecCacheEntry>;
  hidden: string[];
  posterMode: PosterMode;
  /** Duels carried in a v2 export (v1 exports have none). */
  duels?: DuelRecord[];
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

  /** Who writes: set by the sync layer so local stamps carry this device's id. */
  clientId = 'local';
  /** Queue changes for the backend only once this database is linked to a profile. */
  linked = false;

  private queue(tx: IDBTransaction, entity: Entity, key: string, value: unknown, deleted = false, at = Date.now()): void {
    const k = entity + ':' + key;
    tx.objectStore('stamps').put({ t: at, c: this.clientId } satisfies Stamp, k);
    if (this.linked) tx.objectStore('outbox').put({ entity, key, value: deleted ? null : value, deleted, updated_at: at } satisfies Change, k);
  }

  /** Write only what changed between two states, in one transaction (and queue each changed record for sync). */
  async saveState(prev: RankState, next: RankState): Promise<void> {
    const tx = this.db.transaction(['meta', 'titles', 'kv', 'outbox', 'stamps'], 'readwrite');
    const meta = tx.objectStore('meta');
    const titles = tx.objectStore('titles');
    const kv = tx.objectStore('kv');
    for (const id of new Set([...Object.keys(prev.m), ...Object.keys(next.m)])) {
      if (!next.m[id]) {
        if (prev.m[id]) {
          meta.delete(id);
          this.queue(tx, 'meta', id, null, true);
        }
      } else if (!same(prev.m[id], next.m[id])) {
        meta.put(next.m[id], id);
        this.queue(tx, 'meta', id, next.m[id]);
      }
    }
    const before = new Map(prev.custom.map((c) => [c.id, c]));
    const after = new Map(next.custom.map((c) => [c.id, c]));
    for (const [id, c] of after) if (!same(before.get(id), c)) { titles.put(c, id); this.queue(tx, 'title', id, c); }
    for (const id of before.keys()) if (!after.has(id)) { titles.delete(id); this.queue(tx, 'title', id, null, true); }
    const kvSet = (key: string, a: unknown, b: unknown) => {
      if (same(a, b)) return;
      kv.put(b, key);
      this.queue(tx, 'kv', key, b);
    };
    kvSet('customOrder', prev.custom.map((c) => c.id), next.custom.map((c) => c.id));
    kvSet('order', prev.order, next.order);
    kvSet('removed', prev.removed, next.removed);
    await done(tx);
  }

  /** Replace everything (used by "Import from v1"). */
  async replaceAll(s: Snapshot): Promise<void> {
    const keep: Record<string, unknown> = {};
    for (const k of LINK_KEYS) keep[k] = await this.getKv(k);
    const tx = this.db.transaction([...STORES], 'readwrite');
    for (const name of DATA_STORES) tx.objectStore(name).clear();
    tx.objectStore('stamps').clear();
    tx.objectStore('outbox').clear();
    for (const k of LINK_KEYS) if (keep[k] !== undefined) tx.objectStore('kv').put(keep[k], k);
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
    // an import is the newest version of everything: stamp it now (and send it all if linked)
    await this.queueEverything(Date.now());
  }

  async putPoster(id: string, e: PosterEntry): Promise<void> {
    await this.putPosters({ [id]: e });
  }

  async putPosters(entries: Record<string, PosterEntry>): Promise<void> {
    const tx = this.db.transaction(['posters', 'outbox', 'stamps'], 'readwrite');
    for (const [id, e] of Object.entries(entries)) {
      tx.objectStore('posters').put(e, id);
      this.queue(tx, 'poster', id, e);
    }
    await done(tx);
  }

  async deletePosters(ids: string[]): Promise<void> {
    const tx = this.db.transaction(['posters', 'outbox', 'stamps'], 'readwrite');
    for (const id of ids) {
      tx.objectStore('posters').delete(id);
      this.queue(tx, 'poster', id, null, true);
    }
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
    const tx = this.db.transaction(['hidden', 'outbox', 'stamps'], 'readwrite');
    tx.objectStore('hidden').put(true, key);
    this.queue(tx, 'hidden', key, true);
    await done(tx);
  }

  /* ---------------- duels (append-only) ---------------- */
  async addDuels(duels: DuelRecord[]): Promise<number> {
    const tx = this.db.transaction(['duels', 'outbox'], 'readwrite');
    const os = tx.objectStore('duels');
    const have = new Set((await req(os.getAllKeys())).map(String));
    let added = 0;
    for (const d of duels) {
      if (have.has(d.id)) continue;
      os.put(d, d.id);
      if (this.linked) tx.objectStore('outbox').put({ entity: 'duel', key: d.id, value: d, deleted: false, updated_at: d.at } satisfies Change, 'duel:' + d.id);
      added++;
    }
    await done(tx);
    return added;
  }

  async duels(): Promise<DuelRecord[]> {
    return Object.values(await readAll<DuelRecord>(this.db, 'duels')).sort((a, b) => a.at - b.at);
  }

  /* ---------------- sync support ---------------- */
  async getKv<T>(key: string): Promise<T | undefined> {
    const tx = this.db.transaction('kv', 'readonly');
    return (await req(tx.objectStore('kv').get(key))) as T | undefined;
  }

  async setKv(key: string, value: unknown): Promise<void> {
    const tx = this.db.transaction('kv', 'readwrite');
    tx.objectStore('kv').put(value, key);
    await done(tx);
  }

  async outbox(): Promise<Change[]> {
    return Object.values(await readAll<Change>(this.db, 'outbox'));
  }

  /** Drop sent changes, unless the record changed again while the request was in flight. */
  async ackOutbox(sent: Change[]): Promise<void> {
    const tx = this.db.transaction('outbox', 'readwrite');
    const os = tx.objectStore('outbox');
    for (const c of sent) {
      const k = c.entity + ':' + c.key;
      const cur = (await req(os.get(k))) as Change | undefined;
      if (cur && cur.updated_at === c.updated_at) os.delete(k);
    }
    await done(tx);
  }

  /**
   * Stamp and (if linked) queue every current record. Used when a database is first linked to a profile (keeping
   * the existing stamps, so older local data loses to newer server data) and after an import (`at` = now).
   */
  async queueEverything(at?: number): Promise<number> {
    const [meta, titles, kv, posters, hidden, duels, stamps] = await Promise.all([
      readAll<Meta>(this.db, 'meta'), readAll<Title>(this.db, 'titles'), readAll<unknown>(this.db, 'kv'),
      readAll<PosterEntry>(this.db, 'posters'), readAll<boolean>(this.db, 'hidden'), readAll<DuelRecord>(this.db, 'duels'), readAll<Stamp>(this.db, 'stamps'),
    ]);
    const tx = this.db.transaction(['outbox', 'stamps'], 'readwrite');
    const os = tx.objectStore('outbox');
    let n = 0;
    const put = (entity: Entity, key: string, value: unknown) => {
      const k = entity + ':' + key;
      const t = at ?? stamps[k]?.t ?? 1;
      if (at !== undefined) tx.objectStore('stamps').put({ t, c: this.clientId } satisfies Stamp, k);
      if (this.linked) os.put({ entity, key, value, deleted: false, updated_at: t } satisfies Change, k);
      n++;
    };
    for (const [id, m] of Object.entries(meta)) put('meta', id, m);
    for (const [id, t] of Object.entries(titles)) put('title', id, t);
    for (const key of ['order', 'removed', 'customOrder']) if (key in kv) put('kv', key, kv[key]);
    for (const [id, p] of Object.entries(posters)) put('poster', id, p);
    for (const key of Object.keys(hidden)) put('hidden', key, true);
    for (const d of Object.values(duels)) {
      if (!this.linked) break;
      os.put({ entity: 'duel', key: d.id, value: d, deleted: false, updated_at: d.at } satisfies Change, 'duel:' + d.id);
      n++;
    }
    await done(tx);
    return n;
  }

  /**
   * Apply records pulled from the server with last-write-wins against the local stamps.
   * Returns how many changed locally (the caller reloads its state when this is > 0).
   */
  async applyRemote(changes: (Change & { client_id: string })[]): Promise<number> {
    const tx = this.db.transaction([...DATA_STORES, 'stamps'], 'readwrite');
    const stamps = tx.objectStore('stamps');
    let changed = 0;
    for (const c of changes) {
      if (c.entity === 'duel') {
        const v = c.value as DuelRecord | null;
        if (v && typeof v.w === 'string' && typeof v.l === 'string') {
          tx.objectStore('duels').put({ ...v, id: c.key }, c.key);
          changed++;
        }
        continue;
      }
      const k = c.entity + ':' + c.key;
      const cur = (await req(stamps.get(k))) as Stamp | undefined;
      if (cur && (cur.t > c.updated_at || (cur.t === c.updated_at && cur.c >= c.client_id))) continue;
      stamps.put({ t: c.updated_at, c: c.client_id } satisfies Stamp, k);
      const store = { meta: 'meta', title: 'titles', kv: 'kv', poster: 'posters', hidden: 'hidden' }[c.entity] as StoreName;
      if (c.deleted || c.value === null || c.value === undefined) tx.objectStore(store).delete(c.key);
      else tx.objectStore(store).put(c.value, c.key);
      changed++;
    }
    await done(tx);
    return changed;
  }

  async setPosterMode(mode: PosterMode): Promise<void> {
    const tx = this.db.transaction('kv', 'readwrite');
    tx.objectStore('kv').put(mode, 'posterMode');
    await done(tx);
  }
}
