/**
 * The app store: v1's global state and functions, as one object the React views subscribe to.
 * State changes go through change(), which keeps an undo stack, persists only the diff to IndexedDB,
 * and notifies the views. TMDB lookups, recommendations and lists are cached here too.
 */
import { COLLECTIONS } from '../data/catalog';
import {
  answerDuel, buildIndex, deriveDuels, duelDone, duelMid, filmId, guideDuel, insertCandidate, isSeen, kindIds, kindOf, kindWord, meta, moveInKind,
  nextCandidate, poolFor, rankNo, reorderKind, setMeta, startDuel, stars, type Duel, type Index,
} from './ranking';
import { DEMO, demoData } from './demo';
import { impliedComparisons, type LbApply, type ProfileFile } from './letterboxd';
import { recKey, scoreRecs, seeds, type Rec } from './recs';
import type { Snapshot } from './storage/repository';
import { DB_NAME, Repository } from './storage/repository';
import { api, statusText, Syncer, type ModelRec, type Profile, type TitleUpload } from './sync';
import { compact, IMG, lookupTitle, tmdb } from './tmdb';
import type { DuelRecord, Kind, Meta, PosterEntry, PosterMode, RankState, RecCacheEntry, Title, TmdbItem } from './types';
export type { Duel };
import { emptyState } from './types';

const WEEK = 7 * 864e5;
const SIZES: Record<string, string> = { sm: 'w154', lg: 'w500' };
export type Size = 'sm' | 'lg' | undefined;

export interface Source {
  key: string;
  name: string;
  path?: string;
  k?: Kind;
  params?: Record<string, string>;
  col?: { name: string; films: [string, number, string][] };
}
export const SOURCES: Source[] = [
  { key: 'foryou', name: 'For you' },
  { key: 'trend', name: 'Trending this week', path: 'trending/all/week' },
  { key: 'popm', name: 'Popular films', path: 'movie/popular', k: 'movie' },
  { key: 'topm', name: 'Top rated films', path: 'movie/top_rated', k: 'movie' },
  { key: 'newm', name: 'In cinemas', path: 'movie/now_playing', k: 'movie', params: { region: 'IN' } },
  { key: 'ind', name: 'Popular Indian films', path: 'discover/movie', k: 'movie', params: { with_origin_country: 'IN', sort_by: 'popularity.desc', 'vote_count.gte': '50' } },
  { key: 'popt', name: 'Popular TV', path: 'tv/popular', k: 'tv' },
  { key: 'topt', name: 'Top rated TV', path: 'tv/top_rated', k: 'tv' },
  ...COLLECTIONS.map((c, i) => ({ key: 'c' + i, name: c.name, col: c })),
];

export interface ListState {
  items: TmdbItem[];
  page: number;
  pages: number;
  busy: boolean;
  err: boolean;
}

/** Something that can go on the list: a Title, a TMDB item, or a collection row. */
export interface Candidate {
  id?: string;
  t: string;
  y: number | null;
  d?: string;
  k?: Kind | 'tv';
  tm?: number;
  pp?: string | null;
  ov?: string;
  g?: number[];
  va?: number;
  vc?: number;
}

export class AppStore {
  state: RankState = emptyState();
  idx: Index = buildIndex(this.state);
  undoStack: string[] = [];
  duel: Duel | null = null;
  skip = new Set<string>();
  rkKind: Kind = 'movie';
  posters: Record<string, PosterEntry> = {};
  recs: Record<string, RecCacheEntry> = {};
  hidden = new Set<string>();
  posterMode: PosterMode = 'real';
  saveStatus = 'Loading your list…';
  toastMsg: { text: string; id: number; undo: boolean } | null = null;
  ready = false;
  version = 0;
  lists = new Map<string, ListState>();
  private repo: Repository | null = null;
  syncer: Syncer | null = null;
  /** Backend profiles (null = backend not reachable). */
  profiles: Profile[] | null = null;
  dbName = DB_NAME;
  duelCount = 0;
  private writing: Promise<void> = Promise.resolve();
  private listeners = new Set<() => void>();
  private emitQueued = false;
  private toastTimer: ReturnType<typeof setTimeout> | undefined;
  /** poster lookups */
  readonly lk = { wait: new Map<string, Candidate>(), busy: new Set<string>(), failed: new Set<string>(), seen: new Set<string>(), timer: undefined as ReturnType<typeof setTimeout> | undefined };
  private recBusy = new Set<string>();
  recFail = new Set<string>();
  private dirBusy = new Set<string>();
  imgDone = new Set<string>();

  /* ---------------- plumbing ---------------- */
  subscribe = (fn: () => void): (() => void) => {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  };
  getVersion = (): number => this.version;
  emit(): void {
    this.version++;
    this.listeners.forEach((fn) => fn());
  }
  /** Batch many async updates (poster lookups) into one render. */
  emitSoon(): void {
    if (this.emitQueued) return;
    this.emitQueued = true;
    setTimeout(() => {
      this.emitQueued = false;
      this.emit();
    }, 30);
  }

  async init(repo?: Repository | null, opts: { sync?: boolean } = {}): Promise<void> {
    try {
      if (repo === undefined) {
        this.dbName = (typeof localStorage !== 'undefined' && localStorage.getItem('reelrank-active-db')) || DB_NAME;
        this.repo = await Repository.open(this.dbName);
      } else this.repo = repo;
      if (this.repo) this.applySnapshot(await this.repo.load());
      if (DEMO && !this.state.order.length && !Object.keys(this.state.m).length) await this.seedDemo();
      this.saveStatus = Object.keys(this.state.m).length || this.state.order.length ? 'Saved in this browser' : 'Nothing rated yet';
      if (this.repo) {
        this.syncer = new Syncer(this.repo, { onRemote: () => this.reloadFromRepo(), onStatus: () => this.onSyncStatus(), titles: () => this.titleUploads() });
        await this.syncer.init();
        await this.backfillDerived();
        this.duelCount = (await this.repo.duels()).length;
      }
    } catch {
      this.repo = null;
      this.saveStatus = 'Storage unavailable: changes last until you close the tab';
    }
    this.ready = true;
    this.emit();
    this.queueAllPosters();
    if (opts.sync !== false && this.syncer && !DEMO) {
      this.syncer.start();
      void this.loadProfiles();
    }
  }

  /** Demo build: start from the bundled sample profile with drawn posters (the user can change anything). */
  private async seedDemo(): Promise<void> {
    const d = await demoData();
    const snap: Snapshot = { state: structuredClone(d.state), posters: {}, recs: {}, hidden: [], posterMode: 'drawn' };
    if (this.repo) {
      await this.repo.replaceAll(snap);
      await this.repo.addDuels(deriveDuels(snap.state, buildIndex(snap.state), Date.now()));
      await this.repo.setKv('derivedDone', true);
    }
    this.applySnapshot(snap);
  }

  /* ---------------- backend profiles and sync ---------------- */
  private onSyncStatus(): void {
    if (this.syncer && this.syncer.profileId) this.saveStatus = statusText(this.syncer.status);
    this.emitSoon();
  }
  private async reloadFromRepo(): Promise<void> {
    if (!this.repo) return;
    const prevDuel = this.duel;
    this.applySnapshot(await this.repo.load());
    this.duelCount = (await this.repo.duels()).length;
    this.duel = prevDuel;
    this.emitSoon();
  }
  async loadProfiles(): Promise<void> {
    const h = await api.health();
    try {
      this.profiles = h ? await api.profiles() : null;
    } catch {
      this.profiles = null;
    }
    this.emitSoon();
  }
  /** Switch to (or create) a backend profile. The first profile chosen takes over this browser's existing data. */
  async useProfile(p: Profile | { create: string }): Promise<void> {
    const prof = 'create' in p ? await api.createProfile(p.create) : p;
    const map: Record<string, string> = JSON.parse(localStorage.getItem('reelrank-dbs') || '{}');
    let db = map[prof.id];
    if (!db) {
      db = this.syncer?.profileId ? `${DB_NAME}-${prof.id}` : this.dbName;
      map[prof.id] = db;
      localStorage.setItem('reelrank-dbs', JSON.stringify(map));
    }
    localStorage.setItem('reelrank-active-db', db);
    if (db !== this.dbName) {
      this.syncer?.stop();
      this.repo?.close();
      this.undoStack = [];
      this.duel = null;
      this.skip.clear();
      await this.init();
    }
    if (this.syncer && this.syncer.profileId !== prof.id) await this.syncer.link(prof);
    await this.loadProfiles();
    this.toast(`Using profile ${prof.name}`);
  }
  activeProfile(): string | null {
    return this.syncer?.profileId ?? null;
  }
  private titleUploads(): TitleUpload[] {
    return this.idx.list.map((f) => {
      const e = this.posters[f.id] || {};
      const meta: Record<string, unknown> = {};
      if (e.g) meta.g = e.g;
      if (e.va) meta.va = e.va;
      if (e.ov) meta.ov = e.ov;
      if (e.pp) meta.pp = e.pp;
      return { id: f.id, title: f.t, year: f.y, kind: kindOf(f), director: f.d || '', tmdb_id: e.tm ?? f.tm ?? null, meta };
    });
  }

  /* ---------------- duel log ---------------- */
  /** Every answer is kept: it is the preference model's training data. */
  private logDuels(ds: DuelRecord[]): void {
    if (!this.repo || !ds.length) return;
    void this.repo.addDuels(ds).then((n) => {
      this.duelCount += n;
      this.syncer?.schedule();
    });
  }
  /** Rankings that existed before duels were logged (v1 data, imports) get implied comparisons, once. */
  private async backfillDerived(): Promise<void> {
    if (!this.repo || !this.state.order.length) return;
    if (await this.repo.getKv('derivedDone')) return;
    await this.repo.addDuels(deriveDuels(this.state, this.idx, Date.now()));
    await this.repo.setKv('derivedDone', true);
  }

  private applySnapshot(s: Snapshot): void {
    this.state = s.state;
    this.idx = buildIndex(this.state);
    this.posters = s.posters;
    this.recs = s.recs;
    this.hidden = new Set(s.hidden);
    this.posterMode = s.posterMode;
  }

  /** Mutate a copy of the state; the result is persisted (diff only), undoable, and announced. */
  change(fn: (draft: RankState, idx: Index) => void, label?: string): void {
    const prev = this.state;
    this.undoStack.push(JSON.stringify(prev));
    if (this.undoStack.length > 40) this.undoStack.shift();
    const draft: RankState = structuredClone(prev);
    fn(draft, buildIndex(draft));
    const idx = buildIndex(draft);
    draft.order = draft.order.filter((id) => idx.map.has(id));
    this.state = draft;
    this.idx = idx;
    this.persist(prev, draft);
    if (label) this.toast(label, true);
    this.emit();
  }

  /** Called after every local write. */
  private afterWrite(): void {
    this.syncer?.schedule();
  }

  private persist(prev: RankState, next: RankState): void {
    if (!this.repo) return;
    const repo = this.repo;
    this.writing = this.writing
      .then(() => repo.saveState(prev, next))
      .then(
        () => {
          if (!this.syncer?.profileId) this.saveStatus = 'Saved in this browser';
          this.afterWrite();
        },
        () => {
          this.saveStatus = "Couldn't save: storage is full or blocked";
          this.emitSoon();
        },
      );
  }

  /** Resolves when every pending IndexedDB write has finished. */
  flush(): Promise<void> {
    return this.writing;
  }

  undo(): void {
    const s = this.undoStack.pop();
    if (!s) return;
    const prev = this.state;
    this.state = JSON.parse(s);
    this.idx = buildIndex(this.state);
    this.persist(prev, this.state);
    this.toast('Undone', false);
    this.emit();
  }

  toast(text: string, undo = false): void {
    this.toastMsg = { text, id: Date.now(), undo };
    clearTimeout(this.toastTimer);
    this.toastTimer = setTimeout(() => {
      this.toastMsg = null;
      this.emit();
    }, undo ? 4000 : 2600);
    this.emitSoon();
  }

  /* ---------------- reading ---------------- */
  byId = (id: string): Title | undefined => this.idx.map.get(id);
  meta = (id: string): Meta => meta(this.state, id);
  rankOf = (id: string): number => this.state.order.indexOf(id);
  rankNo = (id: string): number => rankNo(this.state, this.idx, id);
  kindIds = (k: Kind): string[] => kindIds(this.state, this.idx, k);
  isSeen = (id: string): boolean => isSeen(this.state, id);
  hasTv = (): boolean => this.idx.list.some((f) => kindOf(f) === 'tv');

  /** The title on the list that is this candidate (same id, or the same TMDB title). */
  listMatch(c: Candidate): Title | undefined {
    const k: Kind = c.k === 'tv' ? 'tv' : 'movie';
    const byId = this.idx.map.get(c.id || filmId(c.t, c.y, k));
    if (byId) return byId;
    if (!c.tm) return undefined;
    return this.idx.list.find((f) => (f.tm === c.tm && kindOf(f) === k) || (this.posters[f.id]?.tm === c.tm && (this.posters[f.id].k || 'movie') === k));
  }

  /* ---------------- the duel ---------------- */
  /** Make sure there is a valid duel (or none when everything is ranked). Does not notify. */
  ensureDuel(): Duel | null {
    let d = this.duel;
    const ranked = new Set(this.state.order);
    if (d && (!this.idx.map.has(d.cand) || ranked.has(d.cand))) d = null;
    if (d && d.pool.some((x) => !ranked.has(x))) d = startDuel(this.state, this.idx, d.cand, d.seen);
    if (!d) {
      const c = nextCandidate(this.state, this.idx, this.skip, this.rkKind);
      d = c ? startDuel(this.state, this.idx, c.id, !!(this.meta(c.id).w || this.meta(c.id).r)) : null;
    }
    if (d !== this.duel && d) this.requestGuide(d);
    this.duel = d;
    return d;
  }

  /** Ask the model where the candidate probably goes; a fresh duel then gallops from there (fewer picks). */
  guidedDuels = 0;
  private requestGuide(d: Duel): void {
    const pid = DEMO ? 'demo' : this.syncer?.profileId;
    if (!pid || d.pool.length < 6 || d.g || d.steps) return;
    void api.predict(pid, [d.cand], d.pool).then((r) => {
      const p = r?.ready ? r.predictions[0] : undefined;
      const cur = this.duel;
      if (!p || p.pool_position === undefined || !cur || cur.cand !== d.cand || cur.steps || cur.g || cur.pool.join() !== d.pool.join()) return;
      this.duel = guideDuel(cur, p.pool_position);
      this.guidedDuels++;
      this.emitSoon();
    });
  }
  private restartDuel(seen: boolean): void {
    if (!this.duel) return;
    this.duel = startDuel(this.state, this.idx, this.duel.cand, seen);
    if (!this.duel.pool.length) this.insertCand();
    else {
      this.requestGuide(this.duel);
      this.emit();
    }
  }
  duelSeen(): void {
    this.restartDuel(true);
  }
  duelRate(r: number): void {
    const d = this.duel;
    if (!d) return;
    this.change((s) => setMeta(s, d.cand, { r, w: true }));
    this.restartDuel(true);
  }
  duelSkip(): void {
    if (!this.duel) return;
    this.skip.add(this.duel.cand);
    this.duel = null;
    this.emit();
  }
  duelPick(candWins: boolean): void {
    if (!this.duel) return;
    const other = this.duel.pool[duelMid(this.duel)];
    const at = Date.now();
    const id = 'd-' + (globalThis.crypto?.randomUUID?.() ?? at.toString(36) + Math.random().toString(36).slice(2));
    this.logDuels([candWins ? { id, w: this.duel.cand, l: other, at, source: 'duel' } : { id, w: other, l: this.duel.cand, at, source: 'duel' }]);
    this.duel = answerDuel(this.duel, candWins);
    if (duelDone(this.duel)) this.insertCand();
    else this.emit();
  }
  insertCand(): void {
    const d = this.duel;
    if (!d) return;
    const f = this.byId(d.cand);
    if (!f) return;
    let no = 0;
    this.change((s, idx) => {
      no = insertCandidate(s, idx, d);
    });
    this.duel = null;
    this.toast(`Ranked ${f.t} at #${no} of your ${kindWord(kindOf(f), 2)}`, true);
    this.emit();
  }
  rankIt(id: string): void {
    const f = this.byId(id);
    if (!f) return;
    this.rkKind = kindOf(f);
    this.skip.delete(id);
    this.duel = startDuel(this.state, this.idx, id, true);
    if (!this.duel.pool.length) this.insertCand();
    else {
      this.requestGuide(this.duel);
      this.emit();
    }
  }
  setRkKind(k: Kind): void {
    this.rkKind = k;
    if (this.duel && !this.duel.steps && kindOf(this.byId(this.duel.cand)) !== k) this.duel = null;
    this.emit();
  }
  move(id: string, delta: -1 | 1): void {
    this.change((s, idx) => {
      moveInKind(s, idx, id, delta);
    });
  }
  unrank(id: string): void {
    const f = this.byId(id);
    this.change((s) => {
      const i = s.order.indexOf(id);
      if (i >= 0) s.order.splice(i, 1);
    }, f ? `${f.t} taken out of the ranking` : undefined);
  }
  reorder(k: Kind, ids: string[]): void {
    if (ids.join() === this.kindIds(k).join()) return;
    this.change((s, idx) => reorderKind(s, idx, k, ids));
  }
  poolSize = (id: string): number => poolFor(this.state, this.idx, id).length;

  /* ---------------- per-title actions ---------------- */
  rate(id: string, r: number, label?: string): void {
    this.change((s) => setMeta(s, id, { r, w: true }), label);
  }
  toggleLike(id: string): void {
    this.change((s) => setMeta(s, id, { l: !meta(s, id).l, w: true }));
  }
  toggleWatched(id: string): boolean {
    const on = !this.isSeen(id);
    if (!on && (this.meta(id).r || this.rankOf(id) >= 0)) {
      this.toast('Rated or ranked titles count as watched');
      return false;
    }
    this.change((s) => setMeta(s, id, { w: on }));
    return true;
  }
  setNote(id: string, n: string): void {
    this.change((s) => setMeta(s, id, { n: n.trim() ? n : '' }));
  }
  deleteTitle(id: string): void {
    const f = this.byId(id);
    if (!f) return;
    this.change((s) => {
      if (s.custom.some((c) => c.id === id)) s.custom = s.custom.filter((c) => c.id !== id);
      else s.removed.push(id);
      delete s.m[id];
    }, `Deleted ${f.t}. Undo brings it back.`);
  }

  /** Add titles in ONE change() so one Undo takes them all back. TMDB items fill the poster cache. */
  addFilms(list: Candidate[], label?: string, seen = false): number {
    const have = new Set(this.idx.list.map((f) => f.id));
    const fresh: (Candidate & { id: string })[] = [];
    for (const f of list) {
      if (this.listMatch(f)) continue;
      const id = filmId(f.t, f.y, f.k);
      if (!have.has(id)) {
        have.add(id);
        fresh.push({ ...f, id });
      }
    }
    if (!fresh.length) return 0;
    const seeded: Record<string, PosterEntry> = {};
    for (const f of fresh) {
      if (f.tm && !this.posters[f.id]?.lock) {
        seeded[f.id] = { tm: f.tm, k: f.k === 'tv' ? 'tv' : 'movie', pp: f.pp || null, ov: f.ov, g: f.g || [], va: f.va || 0 };
        this.posters[f.id] = seeded[f.id];
      }
    }
    void this.repo?.putPosters(seeded);
    this.change((s) => {
      for (const f of fresh) {
        if (s.removed.includes(f.id)) s.removed = s.removed.filter((r) => r !== f.id);
        else {
          const c: Title = { id: f.id, t: f.t, y: f.y || null, d: f.d || '' };
          if (f.k === 'tv') c.k = 'tv';
          if (f.tm) c.tm = f.tm;
          s.custom.push(c);
        }
        if (seen) setMeta(s, f.id, { w: true });
      }
    }, label || (fresh.length === 1 ? `Added ${fresh[0].t}` : `Added ${fresh.length} titles`));
    return fresh.length;
  }
  seenOrAdd(f: Candidate, seen: boolean): void {
    const on = this.listMatch(f);
    if (on) {
      if (seen && !(this.meta(on.id).w || this.meta(on.id).r)) this.change((s) => setMeta(s, on.id, { w: true }), `Marked ${on.t} as seen`);
      else this.toast(`${on.t} is already on your list`);
      return;
    }
    this.addFilms([f], seen ? `Added ${f.t} as seen` : `Added ${f.t}`, seen);
  }
  addManual(t: string, y: number | null, d: string, k: Kind): string | null {
    const id = filmId(t, y, k);
    if (this.idx.map.has(id)) {
      this.toast('That title is already on your list');
      return null;
    }
    if (this.state.removed.includes(id)) this.change((s) => void (s.removed = s.removed.filter((r) => r !== id)), `${t} is back on your list`);
    else this.change((s) => void s.custom.push(k === 'tv' ? { id, t, y, d, k } : { id, t, y, d }), `Added ${t}`);
    return id;
  }

  /* ---------------- posters & TMDB data ---------------- */
  posterSrc(id: string, size?: Size): string | null {
    const e = this.posters[id];
    if (this.posterMode !== 'real' || !e || e.pin === 'drawn') return null;
    if (e.pin) return e.pin;
    return e.pp ? IMG + (SIZES[size || ''] || 'w342') + e.pp : null;
  }
  private needsLookup(id: string): boolean {
    const e = this.posters[id];
    if (!e) return true;
    if (e.tm) return e.ov === undefined;
    if (e.none) return !(Date.now() - (e.at || 0) < WEEK);
    return true;
  }
  wantPoster(f: Candidate & { id: string }): void {
    const L = this.lk;
    L.seen.add(f.id);
    if (!this.needsLookup(f.id) || L.wait.has(f.id) || L.busy.has(f.id) || L.failed.has(f.id)) return;
    L.wait.set(f.id, f);
    clearTimeout(L.timer);
    L.timer = setTimeout(() => this.flushLookups(), 60);
  }
  queueAllPosters(): void {
    for (const f of this.idx.list) this.wantPoster(f);
  }
  private flushLookups(): void {
    const L = this.lk;
    const fs = [...L.wait.values()];
    L.wait.clear();
    for (const f of fs) {
      L.busy.add(f.id!);
      lookupTitle(f).then(
        (c) => this.lookupDone(f.id!, c, false),
        (e) => this.lookupDone(f.id!, null, !(e && e.status === 404)),
      );
    }
    this.emitSoon();
  }
  private lookupDone(id: string, c: TmdbItem | null, failed: boolean): void {
    const L = this.lk;
    L.busy.delete(id);
    if (failed) L.failed.add(id); // network trouble: retried later, never cached as "none"
    else {
      const old = this.posters[id] || {};
      const keep: PosterEntry = {};
      if (old.pin) keep.pin = old.pin;
      if (old.lock) keep.lock = true;
      this.posters[id] = c
        ? { tm: c.tm, k: c.k, pp: c.pp, ov: c.ov || '', g: c.g, va: c.va, ...keep }
        : { none: true, at: Date.now(), ...keep };
      void this.repo?.putPoster(id, this.posters[id]).then(() => this.syncer?.schedule(5000));
    }
    this.emitSoon();
  }
  posterProgress(): { loaded: number; total: number; active: boolean } {
    const L = this.lk;
    const ids = new Set([...L.seen, ...this.idx.list.map((f) => f.id)]);
    let loaded = 0;
    for (const id of ids) if (this.posters[id]?.pp || this.posters[id]?.pin) loaded++;
    return { loaded, total: ids.size, active: L.wait.size + L.busy.size > 0 };
  }
  setPosterMode(mode: PosterMode): void {
    this.posterMode = mode;
    void this.repo?.setPosterMode(mode);
    this.emit();
  }
  refreshPosters(): void {
    const drop = Object.keys(this.posters).filter((id) => !this.posters[id]?.lock);
    for (const id of drop) delete this.posters[id];
    void this.repo?.deletePosters(drop);
    this.lk.failed.clear();
    this.queueAllPosters();
    this.toast(this.posterMode === 'real' ? 'Reloading posters from TMDB' : 'Reloading data from TMDB. Switch to Real to see posters.');
    this.emit();
  }
  pinPoster(id: string, entry: PosterEntry, msg: string): void {
    this.posters[id] = entry;
    void this.repo?.putPoster(id, entry);
    this.lk.failed.delete(id);
    this.toast(msg);
    this.emit();
  }
  unpinPoster(id: string): void {
    delete this.posters[id];
    void this.repo?.deletePosters([id]);
    this.lk.failed.delete(id);
    const f = this.byId(id);
    if (f) this.wantPoster(f);
    this.toast('Back to automatic');
    this.emit();
  }
  /** Fill a missing director/creator once, straight onto the saved title (no undo step). */
  fillDirector(id: string): void {
    const e = this.posters[id];
    const c = this.state.custom.find((x) => x.id === id);
    if (!c || c.d || !e?.tm || this.dirBusy.has(id)) return;
    this.dirBusy.add(id);
    const k = e.k === 'tv' ? 'tv' : 'movie';
    tmdb(`${k}/${e.tm}`, k === 'movie' ? { append_to_response: 'credits' } : {}, true).then(
      (j) => {
        const d =
          k === 'tv'
            ? (j.created_by || []).map((x: { name: string }) => x.name).slice(0, 2).join(', ')
            : ((j.credits && j.credits.crew) || []).filter((x: { job: string }) => x.job === 'Director').map((x: { name: string }) => x.name).slice(0, 2).join(', ');
        if (!d) return;
        const prev = this.state;
        const next = structuredClone(prev);
        const cc = next.custom.find((x) => x.id === id);
        if (!cc || cc.d) return;
        cc.d = d;
        this.state = next;
        this.idx = buildIndex(next);
        this.persist(prev, next);
        this.emitSoon();
      },
      () => this.dirBusy.delete(id),
    );
  }

  /* ---------------- discover ---------------- */
  loadList(src: Source): ListState {
    let L = this.lists.get(src.key);
    if (!L) {
      L = { items: [], page: 0, pages: 1, busy: false, err: false };
      this.lists.set(src.key, L);
    }
    if (L.busy || L.page >= L.pages || !src.path) return L;
    const ls = L;
    ls.busy = true;
    ls.err = false;
    tmdb(src.path, { page: ls.page + 1, ...(src.params || {}) }, true)
      .then(
        (j) => {
          const have = new Set(ls.items.map((x) => x.k + x.tm));
          for (const r of j.results || []) {
            if (!src.k && r.media_type !== 'movie' && r.media_type !== 'tv') continue;
            const c = compact(r, src.k);
            if (c.t && !have.has(c.k + c.tm)) {
              have.add(c.k + c.tm);
              ls.items.push(c);
            }
          }
          ls.page = j.page || ls.page + 1;
          ls.pages = Math.min(j.total_pages || 1, 25);
        },
        () => {
          ls.err = true;
        },
      )
      .then(() => {
        ls.busy = false;
        this.emitSoon();
      });
    return ls;
  }
  retryList(key: string): void {
    const L = this.lists.get(key);
    if (L && L.err && !L.items.length) this.lists.delete(key);
  }

  /** Recommendations from the backend's own preference model (null = not available: use TMDB's instead). */
  private modelRecs = new Map<string, { at: number; items: ModelRec[] | null; busy: boolean }>();
  modelRecState(kind: 'all' | Kind, from: number): { items: (Candidate & { id: string; why: string })[]; source: 'model' } | null {
    const pid = DEMO ? 'demo' : this.syncer?.profileId;
    if (!pid || (this.profiles === null && !DEMO)) return null;
    const key = `${pid}|${kind}|${from}|${this.duelCount}|${Object.keys(this.state.m).length}`;
    let e = this.modelRecs.get(key);
    if (!e) {
      e = { at: Date.now(), items: null, busy: true };
      this.modelRecs.set(key, e);
      const entry = e;
      void api.recommendations(pid, kind, from).then((r) => {
        entry.busy = false;
        entry.items = r && r.ready && r.items.length ? r.items : null;
        this.emitSoon();
      });
    }
    if (e.busy || !e.items) return null;
    const items = e.items
      .map((x) => ({ id: x.id, t: x.title, y: x.year, k: x.kind, tm: x.tmdb_id ?? undefined, why: x.why }))
      .filter((x) => !this.listMatch(x) && !(x.tm && this.hidden.has(x.k + ':' + x.tm)));
    return items.length ? { items, source: 'model' } : null;
  }

  recState(kind: 'all' | Kind, from: number): { items: Rec[]; note: string } {
    const S = seeds(this.state, this.idx, this.posters);
    if (!S.length) {
      const some = this.idx.list.some((f) => this.rankOf(f.id) >= 0 || (this.meta(f.id).r || 0) >= 8);
      return {
        items: [],
        note: !some
          ? 'Rank or rate a few titles (or tap “Seen it” and give some stars in the other lists), and recommendations show up here.'
          : typeof navigator !== 'undefined' && navigator.onLine === false
            ? "You're offline. Recommendations need an internet connection."
            : 'Looking up your titles on TMDB first…',
      };
    }
    for (const s of S) {
      const c = this.recs[recKey(this.posters[s.id])];
      if (!c || Date.now() - c.at > WEEK) this.fetchRecs(this.posters[s.id]);
    }
    const items = scoreRecs({
      seeds: S, posters: this.posters, recs: this.recs, hidden: this.hidden, kind, from,
      onList: (x) => !!this.listMatch(x), titleOf: (id) => this.byId(id)?.t, idOf: (x) => filmId(x.t, x.y, x.k),
    });
    const pending = S.filter((s) => !this.recs[recKey(this.posters[s.id])] && !this.recFail.has(recKey(this.posters[s.id]))).length;
    const note = pending
      ? `Finding recommendations… ${S.length - pending} of ${S.length} of your favourites checked`
      : items.length ? '' : this.recFail.size ? "Couldn't reach TMDB. Tap “For you” to try again." : 'Nothing new with these filters. Try “Any year”.';
    return { items, note };
  }
  private fetchRecs(e: PosterEntry): void {
    const k = e.k === 'tv' ? 'tv' : 'movie';
    const key = recKey(e);
    if (this.recBusy.has(key) || this.recFail.has(key)) return;
    this.recBusy.add(key);
    tmdb(`${k}/${e.tm}/recommendations`, { page: 1 })
      .then(
        (j) => {
          const entry: RecCacheEntry = {
            at: Date.now(),
            r: (j.results || []).filter((x: { adult?: boolean }) => !x.adult).map((x: unknown) => {
              const c = compact(x, k);
              delete c.ov;
              return c;
            }),
          };
          this.recs[key] = entry;
          void this.repo?.putRecs(key, entry);
        },
        () => this.recFail.add(key),
      )
      .then(() => {
        this.recBusy.delete(key);
        this.emitSoon();
      });
  }
  hide(x: { k: Kind; tm: number; t: string }): void {
    const key = x.k + ':' + x.tm;
    this.hidden.add(key);
    void this.repo?.addHidden(key);
    this.toast(`${x.t} won't be suggested again`);
    this.emit();
  }

  /* ---------------- import / export ---------------- */
  async importSnapshot(s: Snapshot): Promise<void> {
    if (this.repo) {
      await this.repo.replaceAll(s);
      await this.repo.addDuels(s.duels || []);
      await this.repo.addDuels(deriveDuels(s.state, buildIndex(s.state), Date.now()));
      await this.repo.setKv('derivedDone', true);
      this.duelCount = (await this.repo.duels()).length;
      this.syncer?.schedule(300);
    }
    this.applySnapshot(s);
    this.undoStack = [];
    this.duel = null;
    this.skip.clear();
    this.lk.failed.clear();
    this.saveStatus = 'Saved in this browser';
    this.toast(`Imported ${s.state.order.length} ranked and ${Object.keys(s.state.m).length} rated or watched titles`);
    this.emit();
    this.queueAllPosters();
  }
  /**
   * Import Letterboxd rows in ONE change (one Undo): add missing films, set stars / likes / watched, then log the
   * comparisons the stars imply as duels so the taste model learns from the history straight away.
   */
  applyLetterboxd(items: LbApply[]): { added: number; updated: number; comparisons: number } {
    const have = new Set(this.idx.list.map((f) => f.id));
    const plan: { id: string; item: LbApply; fresh: boolean }[] = [];
    const seenIds = new Set<string>();
    for (const it of items) {
      const on = this.listMatch({ t: it.t, y: it.y, tm: it.tm });
      const id = on ? on.id : filmId(it.t, it.y);
      if (seenIds.has(id)) continue;
      seenIds.add(id);
      plan.push({ id, item: it, fresh: !on && !have.has(id) });
    }
    if (!plan.length) return { added: 0, updated: 0, comparisons: 0 };
    const seeded: Record<string, PosterEntry> = {};
    for (const p of plan) {
      if (p.item.tm && !this.posters[p.id]) seeded[p.id] = this.posters[p.id] = { tm: p.item.tm, k: 'movie', pp: p.item.pp || null, g: [], va: 0 };
    }
    if (Object.keys(seeded).length) void this.repo?.putPosters(seeded);
    const added = plan.filter((p) => p.fresh).length;
    this.change((s) => {
      for (const { id, item, fresh } of plan) {
        if (fresh) {
          if (s.removed.includes(id)) s.removed = s.removed.filter((r) => r !== id);
          else s.custom.push(item.tm ? { id, t: item.t, y: item.y, d: '', tm: item.tm } : { id, t: item.t, y: item.y, d: '' });
        }
        const patch: Meta = { w: true };
        if (item.r) patch.r = item.r;
        if (item.l) patch.l = true;
        setMeta(s, id, patch);
      }
    }, `Imported ${plan.length} films from Letterboxd`);
    const rated = plan.filter((p) => p.item.r).map((p) => [p.id, p.item.r!] as [string, number]);
    const at = Date.now();
    const comps = impliedComparisons(rated).map(([w, l]): DuelRecord => ({ id: `letterboxd:${w}>${l}`, w, l, at, source: 'letterboxd' }));
    if (comps.length) this.logDuels(comps);
    return { added, updated: plan.length - added, comparisons: comps.length };
  }

  /** This profile as a shareable file for taste match (no notes, no posters). */
  profileFile(name: string): ProfileFile {
    const ranking = { movie: this.kindIds('movie'), tv: this.kindIds('tv') };
    const ratings: Record<string, number> = {};
    const likes: string[] = [];
    const watched: string[] = [];
    const used = new Set<string>([...ranking.movie, ...ranking.tv]);
    for (const [id, m] of Object.entries(this.state.m)) {
      if (!this.idx.map.has(id)) continue;
      if (m.r) ratings[id] = m.r / 2;
      if (m.l) likes.push(id);
      if (m.w || m.r) watched.push(id);
      if (m.r || m.l || m.w) used.add(id);
    }
    const titles = [...used].map((id) => {
      const f = this.idx.map.get(id)!;
      const e = this.posters[id];
      const t: ProfileFile['titles'][number] = { id, t: f.t, y: f.y };
      if (f.k === 'tv') t.k = 'tv';
      const tm = f.tm ?? e?.tm;
      if (tm) t.tm = tm;
      if (e?.g?.length) t.g = e.g;
      return t;
    });
    return { format: 'reelrank-profile', version: 1, name: name.trim() || 'Me', exportedAt: new Date().toISOString(), titles, ranking, ratings, likes, watched };
  }

  async exportData(): Promise<unknown> {
    return {
      format: 'reelrank-export', version: 1, app: 'reel-rank-v2', exportedAt: new Date().toISOString(),
      data: {
        'reelrank-v1': this.state, 'reelrank-tmdb-v1': this.posters, 'reelrank-recs-v1': this.recs,
        'reelrank-hidden-v1': [...this.hidden], 'reelrank-poster-mode': this.posterMode,
        'reelrank-duels-v2': this.repo ? await this.repo.duels() : [],
      },
    };
  }
  rankingText(): string {
    const part = (k: Kind) =>
      this.kindIds(k)
        .map((id, i) => {
          const f = this.byId(id)!;
          const m = this.meta(id);
          return `${i + 1}. ${f.t}${f.y ? ' (' + f.y + ')' : ''}${m.r ? ' ' + stars(m.r) : ''}${m.l ? ' ♥' : ''}`;
        })
        .join('\n');
    const tv = part('tv');
    return tv ? 'Films\n' + part('movie') + '\n\nTV shows\n' + tv : part('movie');
  }
}

export const store = new AppStore();
