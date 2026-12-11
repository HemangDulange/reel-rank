/**
 * A deterministic stand-in for the backend's /api/tmdb/* proxy, used in tests and in dev without a backend.
 * Responses have TMDB's real shapes; ids are derived from a hash of the title so they are stable.
 * Posters are null, so the drawn art shows (no network needed).
 */
import type { Params, TmdbAdapter } from './tmdb';

const hash = (s: string): number => {
  let h = 2166136261;
  for (const c of s.toLowerCase()) {
    h ^= c.codePointAt(0)!;
    h = Math.imul(h, 16777619);
  }
  return (h >>> 0) % 900000 + 1000;
};
const GENRES = [18, 80, 35, 878, 12, 27, 10749, 16, 53, 14];
const genres = (id: number) => [GENRES[id % GENRES.length], GENRES[(id >> 3) % GENRES.length]];

function movie(title: string, year: number | null, id = hash(title)) {
  return {
    id, title, original_title: title, release_date: year ? `${year}-06-01` : '', poster_path: null,
    overview: `A ${year || 'timeless'} story about ${title}.`, genre_ids: genres(id), vote_average: 6 + (id % 30) / 10,
    vote_count: 200 + (id % 5000), popularity: 10 + (id % 90), media_type: 'movie',
  };
}
function show(name: string, year: number | null, id = hash(name + ' tv')) {
  return {
    id, name, original_name: name, first_air_date: year ? `${year}-01-15` : '', poster_path: null,
    overview: `A series about ${name}.`, genre_ids: genres(id), vote_average: 7 + (id % 20) / 10,
    vote_count: 100 + (id % 3000), popularity: 5 + (id % 60), media_type: 'tv',
  };
}

const page = (results: unknown[], p = 1, total = 5) => ({ page: p, total_pages: total, total_results: total * 20, results });

export function mockResponse(path: string, params: Params): unknown {
  const q = String(params.query || '');
  const p = Number(params.page || 1);
  if (path === 'search/movie') {
    const y = Number(params.primary_release_year) || 2000;
    return page([movie(q, y), movie(q + ' II', y + 3)]);
  }
  if (path === 'search/tv') {
    const y = Number(params.first_air_date_year) || 2015;
    return page([show(q, y)]);
  }
  if (path === 'search/multi') {
    return page([show(q, 2020), movie(q, 2019), movie(q + ': The Movie', 2022), { id: 1, media_type: 'person', name: q }]);
  }
  let m = path.match(/^(movie|tv)\/(\d+)\/recommendations$/);
  if (m) {
    const base = Number(m[2]);
    const mk = m[1] === 'tv' ? show : movie;
    return page(Array.from({ length: 20 }, (_, n) => mk(`${m![1] === 'tv' ? 'Series' : 'Film'} ${(base + n) % 41}`, 2000 + ((base + n) % 25), 700000 + ((base + n) % 41))), 1, 1);
  }
  m = path.match(/^(movie|tv)\/(\d+)$/);
  if (m) {
    const id = Number(m[2]);
    const d: Record<string, unknown> = m[1] === 'tv' ? show(`Show ${id}`, 2012, id) : movie(`Film ${id}`, 2011, id);
    d.genres = (d.genre_ids as number[]).map((g) => ({ id: g }));
    delete d.genre_ids;
    d.credits = { crew: [{ job: 'Director', name: 'Mock Director' }] };
    d.created_by = [{ name: 'Mock Creator' }];
    return d;
  }
  const lists: Record<string, (n: number) => unknown> = {
    'trending/all/week': (n) => (n % 2 ? movie(`Trending film ${p}-${n}`, 2025) : show(`Trending show ${p}-${n}`, 2024)),
    'movie/popular': (n) => movie(`Popular film ${p}-${n}`, 2015 + (n % 10)),
    'movie/top_rated': (n) => movie(`Top film ${p}-${n}`, 1960 + n * 3),
    'movie/now_playing': (n) => movie(`New film ${p}-${n}`, 2026),
    'discover/movie': (n) => movie(`Indian film ${p}-${n}`, 2010 + (n % 15)),
    'tv/popular': (n) => show(`Popular show ${p}-${n}`, 2018 + (n % 8)),
    'tv/top_rated': (n) => show(`Top show ${p}-${n}`, 2000 + n),
  };
  if (lists[path]) return page(Array.from({ length: 20 }, (_, n) => lists[path](n)), p, 5);
  throw Object.assign(new Error('not found'), { status: 404 });
}

export const mockAdapter: TmdbAdapter = {
  async get(path, params) {
    return mockResponse(path, params);
  },
};
