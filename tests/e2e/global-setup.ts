import { execFileSync } from 'node:child_process';
import { mkdirSync } from 'node:fs';
import { chromium, type FullConfig } from '@playwright/test';

export const AUTH_DIR = 'tests/e2e/.auth';
export const OWNER_STATE = `${AUTH_DIR}/owner.json`;
export const CLIENT_STATE = `${AUTH_DIR}/client.json`;
export const CLIENT_B_STATE = `${AUTH_DIR}/client-b.json`;

const CREDENTIALS = {
  owner: { username: 'owner', password: 'desarrollo-local-2026', home: '/panel', state: OWNER_STATE },
  client: { username: 'cliente', password: 'desarrollo-local-2026', home: '/cliente', state: CLIENT_STATE },
  clientB: { username: 'clienteb', password: 'desarrollo-local-2026', home: '/cliente', state: CLIENT_B_STATE },
};

/**
 * Seeds one deterministic dataset and signs each role in exactly once.
 *
 * Reusing the storage state is not only faster: logging in per test would trip
 * the app's own rate limit (five attempts per email per quarter of an hour),
 * which is a real protection we do not want to weaken for the tests.
 */
export default async function globalSetup(config: FullConfig): Promise<void> {
  execFileSync('pnpm', ['tsx', 'scripts/db-seed.ts'], { stdio: 'inherit' });
  mkdirSync(AUTH_DIR, { recursive: true });

  const baseURL = config.projects[0]?.use.baseURL ?? 'http://localhost:3111';
  const browser = await chromium.launch();

  try {
    // Warm the dev server: the first compile of a route on a cold Turbopack
    // cache can take longer than a test's 45 s budget, and which test pays for
    // it depended on run order. These are the routes an anonymous visitor
    // reaches; the sign-ins below warm the two home pages.
    const anonymous = await browser.newContext({ baseURL });
    const warm = await anonymous.newPage();
    for (const path of ['/', '/entrar', '/sin-conexion']) {
      await warm.goto(path, { waitUntil: 'load', timeout: 120_000 }).catch(() => undefined);
    }
    await anonymous.close();

    for (const who of Object.values(CREDENTIALS)) {
      const context = await browser.newContext({ baseURL });
      const page = await context.newPage();

      await page.goto('/entrar');
      await page.getByLabel('Usuario').fill(who.username);
      await page.getByLabel('Contraseña').fill(who.password);
      await page.getByRole('button', { name: 'Entrar' }).click();
      await page.waitForURL(`**${who.home}`);

      await context.storageState({ path: who.state });
      await context.close();
    }
  } finally {
    await browser.close();
  }
}
