import { describe, expect, it } from 'vitest';
import { epLabel, flatten, ratingColor } from './tv';

describe('deep dive helpers', () => {
  it('colours ratings from rose to mint and clamps the ends', () => {
    expect(ratingColor(3)).toBe(ratingColor(5));
    expect(ratingColor(10)).toBe(ratingColor(9.5));
    expect(ratingColor(7.5)).toBe('rgb(255,201,74)');
    const g = (r: number) => Number(ratingColor(r).match(/\d+/g)![1]);
    expect(g(6)).toBeLessThan(g(7.5)); // greener as ratings rise
  });
  it('labels and flattens episodes in air order', () => {
    expect(epLabel(5, 4)).toBe('S05E04');
    const f = flatten([{ season: 1, episodes: [{ episode: 1, id: 'a', title: '', rating: 8, votes: 1 }, { episode: 2, id: 'b', title: '', rating: 7, votes: 1 }] }, { season: 2, episodes: [{ episode: 1, id: 'c', title: '', rating: 9, votes: 1 }] }]);
    expect(f.map((e) => [e.season, e.episode, e.index])).toEqual([[1, 1, 0], [1, 2, 1], [2, 1, 2]]);
  });
});
