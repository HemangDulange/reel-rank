import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import {
  answerDuel, buildIndex, duelDone, duelMid, filmId, guideDuel, insertCandidate, kindIds, moveInKind, placeIndex, rankByDuels,
  reorderKind, setMeta, slug, startDuel,
} from './ranking';
import type { RankState, Title } from './types';
import { emptyState } from './types';

const titles = (n: number, tvEvery = 0): Title[] =>
  Array.from({ length: n }, (_, i) => (tvEvery && i % tvEvery === 0 ? { id: `s${i}-tv`, t: `S${i}`, y: 2000, d: '', k: 'tv' as const } : { id: `t${i}`, t: `T${i}`, y: 2000, d: '' }));

/** Drive the real duel functions with an oracle, exactly as the UI does, and record every answer. */
function placeAll(state: RankState, base: Title[], order: string[], prefer: (a: string, b: string) => boolean) {
  const answers: [string, string][] = [];
  for (const id of order) {
    const idx = buildIndex(state, base);
    let d = startDuel(state, idx, id, true);
    while (!duelDone(d)) {
      const other = d.pool[duelMid(d)];
      const wins = prefer(id, other);
      answers.push(wins ? [id, other] : [other, id]);
      d = answerDuel(d, wins);
    }
    insertCandidate(state, idx, d);
  }
  return answers;
}

describe('binary insertion by duels', () => {
  it('honours every duel answer and yields a permutation, even for an inconsistent (random) chooser', () => {
    fc.assert(
      fc.property(fc.array(fc.integer(), { minLength: 1, maxLength: 60 }), fc.array(fc.boolean(), { minLength: 1, maxLength: 400 }), (items, coins) => {
        const uniq = [...new Set(items)];
        let i = 0;
        const { order, duels } = rankByDuels(uniq, () => coins[i++ % coins.length]);
        expect([...order].sort((a, b) => a - b)).toEqual([...uniq].sort((a, b) => a - b));
        const pos = new Map(order.map((x, k) => [x, k]));
        for (const [w, l] of duels) expect(pos.get(w)!).toBeLessThan(pos.get(l)!);
      }),
      { numRuns: 300 },
    );
  });

  it('recovers the true order exactly for a consistent chooser, using at most ceil(log2(n+1)) duels per insert', () => {
    fc.assert(
      fc.property(fc.uniqueArray(fc.integer({ min: -1e6, max: 1e6 }), { minLength: 1, maxLength: 80 }), (vals) => {
        const { order, duels } = rankByDuels(vals, (a, b) => a > b);
        expect(order).toEqual([...vals].sort((a, b) => b - a));
        const bound = vals.reduce((acc, _, k) => acc + Math.ceil(Math.log2(k + 1)), 0);
        expect(duels.length).toBeLessThanOrEqual(bound);
      }),
    );
  });

  it('through the app duel functions: consistent total order per kind, star buckets respected, TV never mixed with films', () => {
    fc.assert(
      fc.property(
        fc.integer({ min: 2, max: 40 }),
        fc.array(fc.integer({ min: 0, max: 10 }), { minLength: 40, maxLength: 40 }),
        fc.array(fc.double({ min: 0, max: 1, noNaN: true }), { minLength: 40, maxLength: 40 }),
        (n, ratings, noise) => {
          const base = titles(n, 3);
          const state = emptyState();
          base.forEach((f, i) => ratings[i] && setMeta(state, f.id, { r: ratings[i] }));
          // hidden utility: stars dominate, noise orders titles within a star bucket
          const util = new Map(base.map((f, i) => [f.id, (ratings[i] || 0) * 10 + noise[i]]));
          const answers = placeAll(state, base, base.map((f) => f.id), (a, b) => util.get(a)! > util.get(b)!);
          const idx = buildIndex(state, base);
          for (const k of ['movie', 'tv'] as const) {
            const ids = kindIds(state, idx, k);
            const rated = ids.filter((id) => state.m[id]?.r);
            // rated titles end up sorted by stars, highest first
            const rs = rated.map((id) => state.m[id].r!);
            expect(rs).toEqual([...rs].sort((a, b) => b - a));
            // within a star bucket the order matches the hidden utility
            for (let j = 1; j < rated.length; j++) {
              if (state.m[rated[j]].r === state.m[rated[j - 1]].r) expect(util.get(rated[j - 1])!).toBeGreaterThanOrEqual(util.get(rated[j])!);
            }
          }
          expect(new Set(state.order).size).toBe(state.order.length);
          expect(state.order.length).toBe(n);
          // every duel compared two titles of the same kind and was honoured
          const pos = new Map(state.order.map((x, k) => [x, k]));
          for (const [w, l] of answers) {
            expect(w.endsWith('-tv')).toBe(l.endsWith('-tv'));
            expect(pos.get(w)!).toBeLessThan(pos.get(l)!);
          }
        },
      ),
      { numRuns: 150 },
    );
  });
});

describe('placement details', () => {
  const base = titles(6);
  it('places a title with unique stars above the first title with fewer stars', () => {
    const s = emptyState();
    s.order = ['t0', 't1', 't2'];
    setMeta(s, 't0', { r: 10 });
    setMeta(s, 't1', { r: 8 });
    setMeta(s, 't2', { r: 4 });
    setMeta(s, 't3', { r: 6 });
    const idx = buildIndex(s, base);
    const d = startDuel(s, idx, 't3', true);
    expect(d.pool).toEqual([]);
    expect(placeIndex(s, idx, d)).toBe(2);
  });
  it('moves within a kind and reorders only that kind', () => {
    const b = titles(6, 2); // s0-tv, t1, s2-tv, t3, s4-tv, t5
    const s = emptyState();
    s.order = ['s0-tv', 't1', 's2-tv', 't3', 's4-tv', 't5'];
    const idx = buildIndex(s, b);
    expect(moveInKind(s, idx, 't3', -1)).toBe(true);
    expect(s.order).toEqual(['s0-tv', 't3', 's2-tv', 't1', 's4-tv', 't5']);
    reorderKind(s, idx, 'tv', ['s4-tv', 's0-tv', 's2-tv']);
    expect(s.order).toEqual(['s4-tv', 't3', 's0-tv', 't1', 's2-tv', 't5']);
    expect(moveInKind(s, idx, 's4-tv', -1)).toBe(false);
  });
});

describe('ids', () => {
  it('matches v1 exactly', () => {
    expect(slug('8½')).toBe('81-2');
    expect(filmId('The Godfather', 1972)).toBe('the-godfather-1972');
    expect(filmId('Panchayat', 2020, 'tv')).toBe('panchayat-2020-tv');
    expect(filmId('Mystery', null)).toBe('mystery-x');
  });
});

describe('model-guided galloping duel', () => {
  it('places exactly for a consistent chooser from any predicted start, honouring every answer', () => {
    fc.assert(
      fc.property(fc.uniqueArray(fc.integer({ min: 0, max: 1e6 }), { minLength: 2, maxLength: 60 }), fc.integer({ min: -5, max: 70 }), (vals, start) => {
        const cand = vals[vals.length - 1];
        const ranked = vals.slice(0, -1).sort((a, b) => b - a);
        const ids = ranked.map((v) => 'r' + v);
        let d = guideDuel({ cand: 'c', pool: ids, lo: 0, hi: ids.length, steps: 0, seen: true }, start);
        const answers: [number, number][] = [];
        while (!duelDone(d)) {
          const other = ranked[duelMid(d)];
          answers.push(cand > other ? [cand, other] : [other, cand]);
          d = answerDuel(d, cand > other);
        }
        expect(d.lo).toBe(ranked.filter((v) => v > cand).length);
        const err = Math.abs(Math.min(Math.max(start, 0), ids.length - 1) - d.lo);
        expect(d.steps).toBeLessThanOrEqual(2 * Math.ceil(Math.log2(err + 1)) + 2);
        const final = [...ranked.slice(0, d.lo), cand, ...ranked.slice(d.lo)];
        for (const [w, l] of answers) expect(final.indexOf(w)).toBeLessThan(final.indexOf(l));
      }),
      { numRuns: 400 },
    );
  });
  it('a perfect prediction costs two picks', () => {
    const pool = Array.from({ length: 100 }, (_, i) => 'r' + i);
    let d = guideDuel({ cand: 'c', pool, lo: 0, hi: 100, steps: 0, seen: true }, 50);
    d = answerDuel(d, true); // beats r50
    d = answerDuel(d, false); // loses to r49
    expect(duelDone(d)).toBe(true);
    expect([d.lo, d.steps]).toEqual([50, 2]);
  });
});
