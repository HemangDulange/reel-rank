/**
 * Demo mode (the GitHub Pages build, VITE_DEMO=1): no backend. A sample profile, model scores and recommendations
 * precomputed by the real backend at build time (bench/build_demo.py), drawn posters, no IMDb data.
 */
import type { TasteResult, ProfileFile } from './letterboxd';
import type { ModelRec } from './sync';
import type { RankState } from './types';

export const DEMO = import.meta.env.VITE_DEMO === '1';
export const REPO_URL = 'https://github.com/HemangDulange/reel-rank';
export const SCREENSHOTS_URL = `${REPO_URL}/tree/main/docs/screenshots`;

export interface DemoData {
  state: RankState;
  scores: Record<string, number>;
  recs: (ModelRec & { genres: number[] })[];
  genres: Record<string, number[]>;
  friend: ProfileFile;
  taste: TasteResult;
}

let cached: Promise<DemoData> | null = null;
/** Loaded lazily so the normal build never bundles it. */
export function demoData(): Promise<DemoData> {
  cached ??= import('../demo/demo.json').then((m) => m.default as unknown as DemoData);
  return cached;
}

/** /api/predict, answered from the precomputed scores. */
export async function demoPredict(titleIds: string[], pool?: string[]) {
  const d = await demoData();
  return {
    ready: true,
    predictions: titleIds.map((id) => {
      const score = d.scores[id];
      if (score === undefined) return { id, score: null };
      const p: { id: string; score: number; pool_position?: number } = { id, score };
      if (pool) p.pool_position = pool.filter((x) => x !== id && d.scores[x] !== undefined && d.scores[x] > score).length;
      return p;
    }),
  };
}

/** /api/recommendations, answered from the precomputed list (films only in the demo). */
export async function demoRecs(kind: string, fromYear: number) {
  const d = await demoData();
  if (kind === 'tv') return { ready: true, items: [] };
  return { ready: true, items: d.recs.filter((r) => !fromYear || (r.year || 0) >= fromYear) };
}
