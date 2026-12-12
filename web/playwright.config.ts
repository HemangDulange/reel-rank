import { defineConfig } from '@playwright/test';

// Uses a system Chrome when PW_CHROME is set (offline sandboxes); CI installs Playwright's Chromium instead.
const executablePath = process.env.PW_CHROME || undefined;
const PY = process.env.PYTHON || '.venv/bin/python';
const DB = '/tmp/reelrank-e2e.db';
const IMDB = '/tmp/reelrank-e2e-imdb';
export default defineConfig({
  workers: 1, // the tests share one API database
  testDir: 'e2e',
  timeout: 60_000,
  use: { baseURL: 'http://127.0.0.1:4173', launchOptions: { executablePath } },
  webServer: [
    {
      // the real API: fresh SQLite file, no TMDB key (the web build uses the TMDB mock)
      // synthetic IMDb-shaped data for the TV deep dive (never real IMDb data in tests)
      command: `rm -f ${DB} && cd .. && ${PY} -m pipelines.tests.synth ${IMDB} && ${PY} -m uvicorn api.app.asgi:app --host 127.0.0.1 --port 8010`,
      url: 'http://127.0.0.1:8010/api/health',
      env: { DATABASE_URL: 'sqlite:///' + DB, TMDB_API_KEY: '', CORS_ORIGINS: 'http://127.0.0.1:4173', IMDB_DIR: IMDB },
      reuseExistingServer: false,
      timeout: 60_000,
    },
    {
      command: 'VITE_TMDB_MOCK=1 VITE_API_BASE=http://127.0.0.1:8010 npx vite build --outDir dist-e2e && npx vite preview --outDir dist-e2e --host 127.0.0.1 --port 4173 --strictPort',
      url: 'http://127.0.0.1:4173',
      reuseExistingServer: false,
      timeout: 120_000,
    },
  ],
});
