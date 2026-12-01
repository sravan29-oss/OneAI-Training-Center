import { defineConfig } from '@playwright/test';

const webOrigin = 'http://localhost:25173';
const apiPort = '24000';
const env = { WEB_ORIGIN: webOrigin, PORT: apiPort };
export default defineConfig({
  testDir: './tests/browser',
  fullyParallel: false,
  workers: 2,
  use: {
    baseURL: webOrigin,
    channel: process.env.PLAYWRIGHT_CHANNEL || undefined,
    viewport: { width: 1280, height: 800 },
  },
  webServer: [
    { command: 'npm run dev:api', url: 'http://localhost:' + apiPort + '/api/health', env, timeout: 60000 },
    { command: 'npm run dev:web', url: webOrigin, env: { ...env, VITE_API_URL: '' }, timeout: 60000 },
  ],
});

