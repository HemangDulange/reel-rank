/**
 * Local-first sync with the backend.
 *
 * The app always reads and writes IndexedDB. When this browser's database is linked to a backend profile, every
 * changed record is queued in the outbox; the syncer pushes the outbox and pulls other devices' changes whenever the
 * backend is reachable (on change, every 30 s, and when the browser comes back online). Conflicts resolve per record:
 * the newest write wins, ties go to the higher client id (the server applies the same rule, so all replicas converge).
 */
import { DEMO, demoPredict, demoRecs } from './demo';
import type { Repository } from './storage/repository';
import type { Change } from './types';

export const API_BASE: string = (import.meta.env.VITE_API_BASE as string | undefined) ?? '';

export type SyncState = 'local' | 'syncing' | 'synced' | 'offline' | 'error';
export interface SyncStatus {
  state: SyncState;
  profileName?: string;
  pending: number;
  at?: number;
}

export interface Profile {
  id: string;
  name: string;
}

export interface TitleUpload {
  id: string;
  title: string;
  year: number | null;
  kind: 'movie' | 'tv';
  director: string;
  tmdb_id: number | null;
  meta: Record<string, unknown>;
}

type Fetch = typeof fetch;

export interface ModelRec {
  id: string;
  title: string;
  year: number | null;
  kind: 'movie' | 'tv';
  tmdb_id: number | null;
  score: number;
  because: string[];
  reasons: string[];
  why: string;
}

export const api = {
  async predict(profileId: string, titleIds: string[], pool?: string[], f: Fetch = fetch): Promise<{ ready: boolean; predictions: { id: string; score: number | null; pool_position?: number }[] } | null> {
    if (DEMO) return demoPredict(titleIds, pool);
    try {
      const r = await f(`${API_BASE}/api/predict`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ profile_id: profileId, title_ids: titleIds, pool }), signal: AbortSignal.timeout(8000) });
      return r.ok ? await r.json() : null;
    } catch {
      return null;
    }
  },
  async recommendations(profileId: string, kind: string, fromYear: number, f: Fetch = fetch): Promise<{ ready: boolean; items: ModelRec[] } | null> {
    if (DEMO) return demoRecs(kind, fromYear);
    try {
      const qs = new URLSearchParams({ profile_id: profileId, kind, from_year: String(fromYear), limit: '48' });
      const r = await f(`${API_BASE}/api/recommendations?${qs}`, { signal: AbortSignal.timeout(15000) });
      return r.ok ? await r.json() : null;
    } catch {
      return null;
    }
  },
  async health(f: Fetch = fetch): Promise<{ ok: boolean; tmdb: boolean } | null> {
    if (DEMO) return null;
    try {
      const r = await f(`${API_BASE}/api/health`, { signal: AbortSignal.timeout(4000) });
      return r.ok ? await r.json() : null;
    } catch {
      return null;
    }
  },
  async profiles(f: Fetch = fetch): Promise<Profile[]> {
    const r = await f(`${API_BASE}/api/profiles`);
    if (!r.ok) throw new Error('profiles ' + r.status);
    return r.json();
  },
  async createProfile(name: string, f: Fetch = fetch): Promise<Profile> {
    const r = await f(`${API_BASE}/api/profiles`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ name }) });
    if (!r.ok) throw new Error('create profile ' + r.status);
    return r.json();
  },
};

export class Syncer {
  profileId: string | null = null;
  profileName = '';
  clientId = '';
  cursor = 0;
  status: SyncStatus = { state: 'local', pending: 0 };
  private busy = false;
  private again = false;
  private timer: ReturnType<typeof setTimeout> | undefined;
  private interval: ReturnType<typeof setInterval> | undefined;
  private titlesHash = '';

  constructor(
    private repo: Repository,
    private hooks: { onRemote: () => Promise<void>; onStatus: () => void; titles: () => TitleUpload[] },
    private f: Fetch = (...a) => fetch(...a),
  ) {}

  async init(): Promise<void> {
    this.clientId = (await this.repo.getKv<string>('clientId')) || '';
    if (!this.clientId) {
      this.clientId = 'c-' + (globalThis.crypto?.randomUUID?.() ?? Math.random().toString(36).slice(2));
      await this.repo.setKv('clientId', this.clientId);
    }
    this.profileId = (await this.repo.getKv<string>('profileId')) || null;
    this.profileName = (await this.repo.getKv<string>('profileName')) || '';
    this.cursor = (await this.repo.getKv<number>('cursor')) || 0;
    this.repo.clientId = this.clientId;
    this.repo.linked = !!this.profileId;
    await this.setStatus(this.profileId ? 'offline' : 'local');
  }

  start(): void {
    if (typeof window === 'undefined' || this.interval) return;
    this.interval = setInterval(() => void this.syncNow(), 30000);
    window.addEventListener('online', () => void this.syncNow());
    void this.syncNow();
  }

  stop(): void {
    clearInterval(this.interval);
    clearTimeout(this.timer);
    this.interval = undefined;
  }

  /** Link this browser's data to a backend profile and send everything once. */
  async link(p: Profile): Promise<void> {
    this.profileId = p.id;
    this.profileName = p.name;
    this.cursor = 0;
    await this.repo.setKv('profileId', p.id);
    await this.repo.setKv('profileName', p.name);
    await this.repo.setKv('cursor', 0);
    this.repo.linked = true;
    await this.repo.queueEverything();
    await this.syncNow();
  }

  /** Sync soon (debounced), e.g. after a local change. */
  schedule(ms = 1500): void {
    if (!this.profileId) return;
    clearTimeout(this.timer);
    this.timer = setTimeout(() => void this.syncNow(), ms);
  }

  async syncNow(): Promise<boolean> {
    if (!this.profileId) return false;
    if (this.busy) {
      this.again = true;
      return false;
    }
    this.busy = true;
    let ok = false;
    try {
      const out = await this.repo.outbox();
      await this.setStatus('syncing', out.length);
      const r = await this.f(`${API_BASE}/api/sync`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ profile_id: this.profileId, client_id: this.clientId, since: this.cursor, changes: out }),
      });
      if (!r.ok) throw new Error('sync ' + r.status);
      const res: { changes: (Change & { client_id: string })[]; cursor: number } = await r.json();
      await this.repo.ackOutbox(out);
      const changed = await this.repo.applyRemote(res.changes);
      this.cursor = res.cursor;
      await this.repo.setKv('cursor', res.cursor);
      if (changed) await this.hooks.onRemote();
      await this.uploadTitles();
      ok = true;
      await this.setStatus('synced');
    } catch {
      await this.setStatus(typeof navigator !== 'undefined' && navigator.onLine === false ? 'offline' : 'error');
    } finally {
      this.busy = false;
      if (this.again) {
        this.again = false;
        this.schedule(200);
      }
    }
    return ok;
  }

  /** Send title metadata (ids, years, TMDB ids, genres…) so the backend's model knows the catalogue. */
  private async uploadTitles(): Promise<void> {
    const titles = this.hooks.titles();
    const hash = String(titles.length) + ':' + titles.reduce((h, t) => (h * 31 + (t.id.length + (t.tmdb_id || 0))) % 1e9, 7);
    if (hash === this.titlesHash) return;
    for (let i = 0; i < titles.length; i += 1000) {
      const r = await this.f(`${API_BASE}/api/titles`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(titles.slice(i, i + 1000)) });
      if (!r.ok) return;
    }
    this.titlesHash = hash;
  }

  private async setStatus(state: SyncState, pending?: number): Promise<void> {
    this.status = { state, profileName: this.profileName, pending: pending ?? (await this.repo.outbox()).length, at: Date.now() };
    this.hooks.onStatus();
  }
}

export function statusText(s: SyncStatus): string {
  switch (s.state) {
    case 'local': return 'Saved in this browser';
    case 'syncing': return `Syncing ${s.profileName}…`;
    case 'synced': return `Synced to ${s.profileName}`;
    case 'offline': return `Offline: saved in this browser${s.pending ? `, ${s.pending} to sync` : ''}`;
    case 'error': return `Saved in this browser (server unreachable${s.pending ? `, ${s.pending} to sync` : ''})`;
  }
}
