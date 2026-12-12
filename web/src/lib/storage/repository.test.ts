import { afterEach, describe, expect, it } from 'vitest';
import { migrateV1Export } from '../migrate';
import { emptyState } from '../types';
import { Repository } from './repository';

let n = 0;
const fresh = () => Repository.open(`test-${Date.now()}-${n++}`);
const repos: Repository[] = [];
afterEach(() => repos.splice(0).forEach((r) => r.close()));

describe('Repository (IndexedDB)', () => {
  it('starts empty', async () => {
    const r = await fresh();
    repos.push(r);
    const s = await r.load();
    expect(s.state).toEqual(emptyState());
    expect(s.posterMode).toBe('real');
  });

  it('saves only diffs and loads them back', async () => {
    const r = await fresh();
    repos.push(r);
    const a = emptyState();
    const b = structuredClone(a);
    b.m.x = { r: 8, w: true };
    b.m.y = { l: true };
    b.order = ['x'];
    b.custom = [{ id: 'z-2020', t: 'Z', y: 2020, d: '' }, { id: 'a-2021', t: 'A', y: 2021, d: '' }];
    await r.saveState(a, b);
    const c = structuredClone(b);
    delete c.m.y;
    c.order = ['x', 'z-2020'];
    c.removed = ['heat-1995'];
    await r.saveState(b, c);
    const loaded = await r.load();
    expect(loaded.state).toEqual(c); // includes custom order z, a
  });

  it('replaceAll + load round-trips an imported v1 export', async () => {
    const r = await fresh();
    repos.push(r);
    const snap = migrateV1Export({
      format: 'reelrank-export', version: 1,
      data: {
        'reelrank-v1': { v: 1, m: { a: { r: 6 } }, order: ['a'], custom: [{ id: 'a', t: 'A', y: 2001, d: '' }], removed: [] },
        'reelrank-tmdb-v1': { a: { tm: 1, k: 'movie', pp: null, ov: '', g: [], va: 0 } },
        'reelrank-recs-v1': { 'movie:1': { at: 5, r: [] } },
        'reelrank-hidden-v1': ['movie:9'],
        'reelrank-poster-mode': 'drawn',
      },
    });
    await r.replaceAll(snap);
    const { duels, ...rest } = snap;
    expect(duels).toEqual([]);
    expect(await r.load()).toEqual(rest);
  });

  it('keeps the newest recommendation lists only', async () => {
    const r = await fresh();
    repos.push(r);
    for (let i = 0; i < 5; i++) await r.putRecs('k' + i, { at: i, r: [] }, 3);
    expect(Object.keys((await r.load()).recs).sort()).toEqual(['k2', 'k3', 'k4']);
  });

  it('stores poster picks and hidden titles', async () => {
    const r = await fresh();
    repos.push(r);
    await r.putPoster('a', { pin: 'drawn', lock: true });
    await r.putPosters({ b: { tm: 2 } });
    await r.deletePosters(['b']);
    await r.addHidden('tv:4');
    await r.setPosterMode('drawn');
    const s = await r.load();
    expect(s.posters).toEqual({ a: { pin: 'drawn', lock: true } });
    expect(s.hidden).toEqual(['tv:4']);
    expect(s.posterMode).toBe('drawn');
  });
});
