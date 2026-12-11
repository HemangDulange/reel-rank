import { afterEach, describe, expect, it } from 'vitest';
import { recKey, scoreRecs } from './recs';
import { compact, lookupTitle, pickMatch, queueStats, setAdapter, tmdb, usingMock } from './tmdb';
import { mockAdapter } from './tmdbMock';

afterEach(() => setAdapter(mockAdapter));

describe('TMDB client', () => {
  it('uses the mock adapter in tests', () => expect(usingMock()).toBe(true));

  it('never runs more than 4 requests at once', async () => {
    let live = 0;
    let peak = 0;
    const seen: string[] = [];
    setAdapter({
      async get(path) {
        live++;
        peak = Math.max(peak, live);
        seen.push(path);
        await new Promise((r) => setTimeout(r, 5));
        live--;
        return { path };
      },
    });
    await Promise.all(Array.from({ length: 20 }, (_, i) => tmdb('movie/' + i)));
    expect(peak).toBe(4);
    expect(seen).toHaveLength(20);
    expect(queueStats().live).toBe(0);
  });

  it('sends urgent requests first', async () => {
    const order: string[] = [];
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    setAdapter({
      async get(path) {
        order.push(path);
        await gate;
        return {};
      },
    });
    const ps = ['a', 'b', 'c', 'd', 'e', 'f'].map((p) => tmdb(p));
    const urgent = tmdb('urgent', {}, true);
    release();
    await Promise.all([...ps, urgent]);
    expect(order.indexOf('urgent')).toBe(4); // first one after the 4 already running
  });

  it('shapes results and matches titles like v1', () => {
    const r = [
      { id: 1, title: 'Dr. Strangelove or: How I Learned to Stop Worrying and Love the Bomb', release_date: '1964-01-29' },
      { id: 2, title: 'Strange Love', release_date: '1964-01-01' },
    ];
    expect(pickMatch(r, { t: 'Dr. Strangelove', y: 1964 }, 'movie')?.tm).toBe(1);
    expect(pickMatch([{ id: 3, title: 'Laapataa Ladies', release_date: '2023-09-08' }], { t: 'Laapataa Ladies', y: 2024 }, 'movie')?.tm).toBe(3);
    expect(pickMatch([{ id: 4, title: 'Other', release_date: '1990-01-01' }], { t: 'Sholay', y: 1975 }, 'movie')).toBeNull();
    const c = compact({ id: 5, name: 'Panchayat', first_air_date: '2020-04-03', media_type: 'tv', genre_ids: [35] });
    expect(c).toMatchObject({ tm: 5, k: 'tv', t: 'Panchayat', y: 2020, g: [35] });
  });

  it('looks titles up through the proxy paths only', async () => {
    const paths: string[] = [];
    setAdapter({ async get(path, params) { paths.push(path); return mockAdapter.get(path, params); } });
    const m = await lookupTitle({ t: 'Sholay', y: 1975 });
    expect(m?.t).toBe('Sholay');
    expect(paths).toEqual(['search/movie']);
    await lookupTitle({ t: 'X', y: 2000, tm: 42, k: 'tv' });
    expect(paths.at(-1)).toBe('tv/42');
  });
});

describe('For you scoring', () => {
  it('ranks titles recommended by several strong seeds first, explains why, and filters', () => {
    const posters = { a: { tm: 1, k: 'movie' as const, g: [18] }, b: { tm: 2, k: 'movie' as const, g: [18] } };
    const item = (tm: number, y: number, g: number[]) => ({ tm, k: 'movie' as const, t: 'R' + tm, y, pp: null, g, va: 8, vc: 500 });
    const recs = { [recKey(posters.a)]: { at: 1, r: [item(10, 2015, [18]), item(11, 2015, [27])] }, [recKey(posters.b)]: { at: 1, r: [item(10, 2015, [18]), item(12, 1990, [18])] } };
    const out = scoreRecs({
      seeds: [{ id: 'a', w: 1, how: 'ranked' }, { id: 'b', w: 0.8, how: 'ranked' }], posters, recs, hidden: new Set(['movie:11']),
      onList: () => false, titleOf: (id) => id.toUpperCase(), idOf: (x) => 'id' + x.tm, kind: 'all', from: 2000,
    });
    expect(out.map((x) => x.tm)).toEqual([10]); // 11 hidden, 12 too old
    expect(out[0].why).toBe('Because you ranked A and B');
  });
});
