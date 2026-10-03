import { defineConfig, devices } from '@playwright/test';
import { config } from 'dotenv';

config({ path: '.env.local', quiet: true });

const PORT = Number(process.env.E2E_PORT ?? 3111);
const baseURL = `http://localhost:${PORT}`;

/**
 * End-to-end runs against the development providers and the local PostgreSQL,
 * which is what makes it possible without Docker or cloud credentials
 * (ADR-014). The database is reseeded once, before the whole run.
 */
export default defineConfig({
  testDir: './tests/e2e',
  globalSetup: './tests/e2e/global-setup.ts',
  fullyParallel: false,
  workers: 1,
  // One retry everywhere, not only in CI: a retry runs in a fresh worker, and
  // the one failure seen locally was a WebKit page that never issued its
  // request (no network event in the trace) after ~65 tests in the same
  // worker, on a machine whose iCloud sync churns the project directory.
  retries: 1,
  timeout: 45_000,
  expect: { timeout: 10_000 },
  reporter: process.env.CI ? [['github'], ['html', { open: 'never' }]] : [['list']],
  use: {
    baseURL,
    locale: 'es-ES',
    timezoneId: 'Europe/Madrid',
    trace: 'retain-on-failure',
    screenshot: 'only-on-failure',
  },
  projects: [
    { name: 'movil', use: { ...devices['iPhone 14'] } },
    { name: 'escritorio', use: { ...devices['Desktop Chrome'], viewport: { width: 1440, height: 900 } } },
  ],
  webServer: {
    command: `pnpm dev --port ${PORT}`,
    url: baseURL,
    reuseExistingServer: true,
    timeout: 120_000,
  },
});
