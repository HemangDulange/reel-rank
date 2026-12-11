import { defineConfig } from '@playwright/test';

// Uses a system Chrome when PW_CHROME is set (offline sandboxes); CI installs Playwright's Chromium instead.
const executablePath = process.env.PW_CHROME || undefined;
export default defineConfig({
  testDir: 'e2e',
  timeout: 60_000,
  use: { baseURL: 'http://127.0.0.1:4173', launchOptions: { executablePath } },
  webServer: {
    command: 'VITE_TMDB_MOCK=1 npx vite build --outDir dist-e2e && npx vite preview --outDir dist-e2e --port 4173 --strictPort',
    url: 'http://127.0.0.1:4173',
    reuseExistingServer: !process.env.CI,
    timeout: 120_000,
  },
});
