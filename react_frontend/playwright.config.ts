import { defineConfig, devices } from '@playwright/test';

// Drives the running frontend (`graphcore frontend up`) against the running
// backend. One worker: every spec signs in as the local realm's test user.
//
// Everything runs in Chromium. A sandbox's windows hand a session to another
// origin inside a frame, which each engine treats in its own way, so those
// specs (`sandbox.windows`) also run in Firefox and WebKit.
const windows = /sandbox\.windows\.spec\.ts/;

export default defineConfig({
  testDir: './tests/integration',
  timeout: 60_000,
  expect: { timeout: 15_000 },
  workers: 1,
  reporter: [['list']],
  outputDir: './test-results',
  use: {
    baseURL: process.env.INTEGRATION_BASE_URL ?? 'http://localhost:3042',
    trace: 'retain-on-failure',
  },
  projects: [
    { name: 'chromium', use: { ...devices['Desktop Chrome'] } },
    { name: 'firefox', testMatch: windows, use: { ...devices['Desktop Firefox'] } },
    { name: 'webkit', testMatch: windows, use: { ...devices['Desktop Safari'] } },
  ],
});
