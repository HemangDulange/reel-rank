import { defineConfig } from '@playwright/test';

// The GitHub Pages demo build: no backend at all, served under /reel-rank/ like on Pages.
const executablePath = process.env.PW_CHROME || undefined;
export default defineConfig({
  testDir: 'e2e-demo',
  timeout: 60_000,
  use: { baseURL: 'http://127.0.0.1:4174/reel-rank/', launchOptions: { executablePath } },
  webServer: {
    command: 'npm run build:demo -- --outDir dist-demo && npx vite preview --outDir dist-demo --base /reel-rank/ --host 127.0.0.1 --port 4174 --strictPort',
    url: 'http://127.0.0.1:4174/reel-rank/',
    reuseExistingServer: false,
    timeout: 120_000,
  },
});
