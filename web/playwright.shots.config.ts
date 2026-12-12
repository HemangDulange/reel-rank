import { defineConfig } from '@playwright/test';

// Screenshots for the README (make screenshots). Needs `make imdb` first for the TV deep dive.
// Demo build (4174) for the ranking screens; full build + API with the local IMDb data (4180/8030) for TV.
const executablePath = process.env.PW_CHROME || undefined;
const PY = process.env.PYTHON || '.venv/bin/python';
export default defineConfig({
  testDir: 'shots',
  timeout: 180_000,
  workers: 1,
  use: { launchOptions: { executablePath }, viewport: { width: 1280, height: 860 }, deviceScaleFactor: 1 },
  webServer: [
    {
      command: 'npm run build:demo -- --outDir dist-demo && npx vite preview --outDir dist-demo --base /reel-rank/ --host 127.0.0.1 --port 4174 --strictPort',
      url: 'http://127.0.0.1:4174/reel-rank/',
      timeout: 120_000,
    },
    {
      command: `cd .. && ${PY} -m uvicorn api.app.asgi:app --host 127.0.0.1 --port 8030`,
      url: 'http://127.0.0.1:8030/api/health',
      env: { DATABASE_URL: 'sqlite:////tmp/reelrank-shots.db', TMDB_API_KEY: '', CORS_ORIGINS: 'http://127.0.0.1:4180' },
      timeout: 60_000,
    },
    {
      command: 'VITE_TMDB_MOCK=1 VITE_API_BASE=http://127.0.0.1:8030 npx vite build --outDir dist-shots && npx vite preview --outDir dist-shots --host 127.0.0.1 --port 4180 --strictPort',
      url: 'http://127.0.0.1:4180',
      timeout: 120_000,
    },
  ],
});
