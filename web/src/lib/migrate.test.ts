import { describe, expect, it } from 'vitest';
import { ImportError, migrateV1Export, parseImportFile } from './migrate';

const v1State = {
  v: 1,
  m: { 'the-godfather-1972': { r: 10, l: true, w: true, n: 'note' }, 'heat-1995': { r: 8, w: true }, junk: 'x', 'bad-rating': { r: 99 } },
  order: ['the-godfather-1972', 'heat-1995', 'the-godfather-1972', 7],
  custom: [
    { id: 'panchayat-2020-tv', t: 'Panchayat', y: 2020, d: '', k: 'tv', tm: 221365 },
    { id: 'panchayat-2020-tv', t: 'dupe', y: 2020, d: '' },
    { t: 'no id' },
  ],
  removed: ['sunrise-1927', 'sunrise-1927'],
};
const exportFile = {
  format: 'reelrank-export', version: 1, app: 'reel-rank-v1', exportedAt: '2026-12-11T00:00:00Z',
  data: {
    'reelrank-v1': v1State,
    'reelrank-tmdb-v1': { 'heat-1995': { tm: 949, k: 'movie', pp: '/heat.jpg', ov: 'Plot', g: [80], va: 7.9 } },
    'reelrank-posters-v1': { 'se7en-1995': { src: 'https://upload.wikimedia.org/x.jpg', pinned: true }, 'heat-1995': { pinned: true } },
    'reelrank-recs-v1': { 'movie:949': { at: 1, r: [] }, broken: { at: 'x' } },
    'reelrank-hidden-v1': ['movie:5', 3],
    'reelrank-poster-mode': 'drawn',
  },
};

describe('Import from v1', () => {
  it('migrates a full export', () => {
    const s = migrateV1Export(exportFile);
    expect(s.state.order).toEqual(['the-godfather-1972', 'heat-1995']);
    expect(s.state.m['the-godfather-1972']).toEqual({ r: 10, l: true, w: true, n: 'note' });
    expect(s.state.m.junk).toBeUndefined();
    expect(s.state.m['bad-rating']).toBeUndefined();
    expect(s.state.custom).toEqual([{ id: 'panchayat-2020-tv', t: 'Panchayat', y: 2020, d: '', k: 'tv', tm: 221365 }]);
    expect(s.state.removed).toEqual(['sunrise-1927']);
    expect(s.posters['heat-1995'].tm).toBe(949); // TMDB entry wins over an old Wikipedia pin
    expect(s.posters['se7en-1995']).toEqual({ pin: 'https://upload.wikimedia.org/x.jpg', lock: true });
    expect(Object.keys(s.recs)).toEqual(['movie:949']);
    expect(s.hidden).toEqual(['movie:5']);
    expect(s.posterMode).toBe('drawn');
  });
  it('accepts a bare v1 state object', () => {
    const s = migrateV1Export(v1State);
    expect(s.state.order).toHaveLength(2);
    expect(s.posters).toEqual({});
  });
  it('rejects things that are not Reel Rank data', () => {
    expect(() => parseImportFile('not json')).toThrow(ImportError);
    expect(() => parseImportFile('{"hello": 1}')).toThrow(ImportError);
    expect(() => migrateV1Export({ ...exportFile, version: 9 })).toThrow(/version/);
  });
  it('round-trips v2 exports (same format)', () => {
    const s = migrateV1Export(exportFile);
    const again = migrateV1Export({ format: 'reelrank-export', version: 1, data: { 'reelrank-v1': s.state, 'reelrank-tmdb-v1': s.posters, 'reelrank-recs-v1': s.recs, 'reelrank-hidden-v1': s.hidden, 'reelrank-poster-mode': s.posterMode } });
    expect(again).toEqual(s);
  });
  it('carries duels in v2 exports and drops malformed ones', () => {
    const s = migrateV1Export({ ...exportFile, data: { ...exportFile.data, 'reelrank-duels-v2': [
      { id: 'd1', w: 'a', l: 'b', at: 1 }, { id: 'd2', w: 'a', l: 'a', at: 2 }, { id: 'x', w: 'c', l: 'd', at: 3, derived: true }, { w: 'q' },
    ] } });
    expect(s.duels).toEqual([{ id: 'd1', w: 'a', l: 'b', at: 1, derived: false, source: 'duel' }, { id: 'x', w: 'c', l: 'd', at: 3, derived: true, source: 'derived' }]);
  });
});
