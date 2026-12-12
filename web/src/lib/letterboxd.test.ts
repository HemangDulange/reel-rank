import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { defaultChoice, impliedComparisons, importLetterboxd, LbError, parseProfile, tasteMatch, toApply, verdict, type LbMatch } from './letterboxd';

const film = (over: Partial<LbMatch['film']> = {}): LbMatch['film'] => ({ name: 'Dune', year: 2021, uri: '', rating: 4.5, liked: true, watched: true, watched_date: '', ...over });
const cand = (id: number, title = 'Dune', year: number | null = 2021) => ({ tmdb_id: id, title, original_title: title, year, poster_path: '/p.jpg', score: 1 });

describe('implied comparisons', () => {
  it('matches the Python implementation exactly', () => {
    const got = impliedComparisons([['d', 3], ['a', 5], ['c', 4], ['b', 5], ['e', 3], ['f', 0.5], ['g', 4]]);
    // api/app/letterboxd.py implied_comparisons on the same input
    expect(got).toEqual([['a', 'c'], ['a', 'g'], ['b', 'g'], ['b', 'c'], ['a', 'd'], ['a', 'e'], ['b', 'e'], ['b', 'd'], ['c', 'd'], ['c', 'e'], ['g', 'e'], ['g', 'd'], ['c', 'f'], ['g', 'f'], ['d', 'f'], ['e', 'f']]);
  });
  it('winners always have more stars, and size stays linear', () => {
    fc.assert(fc.property(fc.dictionary(fc.string({ minLength: 1, maxLength: 4 }), fc.integer({ min: 1, max: 10 })), (d) => {
      const comps = impliedComparisons(Object.entries(d));
      expect(comps.length).toBeLessThanOrEqual(4 * Object.keys(d).length);
      for (const [w, l] of comps) expect(d[w]).toBeGreaterThan(d[l]);
    }));
  });
});

describe('choices', () => {
  it('confident matches use TMDB, unmatched rows are added as typed', () => {
    const m: LbMatch = { film: film(), best: cand(438631), confidence: 0.95, needs_review: false, alternatives: [] };
    expect(defaultChoice(m)).toEqual({ kind: 'tmdb', c: cand(438631) });
    expect(defaultChoice({ ...m, best: null, needs_review: true, confidence: 0 })).toEqual({ kind: 'typed' });
    expect(defaultChoice({ ...m, needs_review: true, confidence: 0.3 })).toEqual({ kind: 'typed' });
  });
  it('converts stars to half stars and keeps likes', () => {
    const m: LbMatch = { film: film({ rating: 3.5 }), best: cand(438631), confidence: 1, needs_review: false, alternatives: [] };
    expect(toApply(m, { kind: 'tmdb', c: cand(438631) })).toEqual({ t: 'Dune', y: 2021, tm: 438631, pp: '/p.jpg', r: 7, l: true, w: true });
    expect(toApply({ ...m, film: film({ name: 'Amélie', year: null, rating: null, liked: false }) }, { kind: 'typed' })).toEqual({ t: 'Amélie', y: null, r: undefined, l: false, w: true });
    expect(toApply(m, { kind: 'skip' })).toBeNull();
  });
});

describe('profiles', () => {
  it('rejects files that are not profiles', () => {
    expect(() => parseProfile('nope')).toThrow(LbError);
    expect(() => parseProfile('{"format":"reelrank-export"}')).toThrow(/Reel Rank profile/);
    expect(parseProfile(JSON.stringify({ format: 'reelrank-profile', titles: [], ranking: { movie: [], tv: [] } })).titles).toEqual([]);
  });
  it('verdict bands', () => {
    expect(verdict(null)).toMatch(/Not enough/);
    expect(verdict(90)).toBe('Film soulmates');
    expect(verdict(10)).toBe('Opposite tastes');
  });
});

describe('server calls', () => {
  const file = (name: string, text: string) => new File([text], name);
  it('sends files base64-encoded and returns the server answer', async () => {
    let sent: { files: Record<string, string> } | null = null;
    const fake = (async (_url: string, init: RequestInit) => {
      sent = JSON.parse(init.body as string);
      return new Response(JSON.stringify({ tmdb: true, message: null, stats: { films: 1 }, films: [] }), { status: 200 });
    }) as unknown as typeof fetch;
    const r = await importLetterboxd([file('ratings.csv', 'Date,Name\n2024,Dune ★\n')], fake);
    expect(r.tmdb).toBe(true);
    const decoded = new TextDecoder().decode(Uint8Array.from(atob(sent!.files['ratings.csv']), (c) => c.charCodeAt(0)));
    expect(decoded).toBe('Date,Name\n2024,Dune ★\n');
  });
  it('turns server errors and network failures into readable messages', async () => {
    const bad = (async () => new Response(JSON.stringify({ detail: 'No films found.' }), { status: 422 })) as unknown as typeof fetch;
    await expect(importLetterboxd([file('a.csv', 'x')], bad)).rejects.toThrow('No films found.');
    const down = (async () => { throw new TypeError('fetch failed'); }) as unknown as typeof fetch;
    await expect(importLetterboxd([file('a.csv', 'x')], down)).rejects.toThrow(/server/);
    const p = parseProfile(JSON.stringify({ format: 'reelrank-profile', titles: [], ranking: { movie: [], tv: [] } }));
    await expect(tasteMatch(p, p, down)).rejects.toThrow(/Taste match needs/);
  });
});
