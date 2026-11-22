import { defineConfig, devices } from '@playwright/test';

// Drives the running frontend (`graphcore frontend up`) against the running
// backend. One worker: every spec signs in as the local realm's test user.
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
    ...devices['Desktop Chrome'],
  },
});
