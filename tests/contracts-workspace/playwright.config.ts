import { defineConfig } from '@playwright/test';
export default defineConfig({ testDir: '.', testMatch: 'flow.spec.ts', workers: 1, retries: 0, timeout: 600000,
  expect: { timeout: 40000 }, use: { browserName: 'chromium', headless: true, channel: process.env.PLAYWRIGHT_CHANNEL ?? 'chromium',
    baseURL: process.env.APP_ORIGIN ?? 'http://127.0.0.1:3084', actionTimeout: 90000, navigationTimeout: 180000,
    trace: 'off', video: 'off', screenshot: 'off', viewport: { width: 1440, height: 1000 } } });
