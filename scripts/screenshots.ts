/**
 * Screenshots of the main screens for a visual before/after
 * (docs/screenshots). Needs the dev server on PORT (default 3111) against the
 * seeded development database (pnpm db:seed).
 *
 *   pnpm tsx scripts/screenshots.ts docs/screenshots/fase1/antes
 */

import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { chromium, type Page } from '@playwright/test';

const BASE = process.env.SCREENSHOT_BASE_URL ?? 'http://localhost:3111';
const PASSWORD = 'desarrollo-local-2026';
const out = process.argv[2] ?? 'docs/screenshots';
const SIZES = [
  { name: '390', width: 390, height: 844 },
  { name: '1280', width: 1280, height: 900 },
];

async function login(page: Page, username: string): Promise<void> {
  await page.goto(`${BASE}/entrar`);
  await page.getByLabel('Usuario').fill(username);
  await page.getByLabel('Contraseña').fill(PASSWORD);
  await page.getByRole('button', { name: 'Entrar' }).click();
  await page.waitForURL((url) => !url.pathname.startsWith('/entrar'));
}

async function logout(page: Page, settingsPath: string): Promise<void> {
  await page.goto(`${BASE}${settingsPath}`);
  await page.getByRole('button', { name: 'Salir' }).click();
  await page.waitForURL(/\/entrar/);
}

async function shoot(page: Page, name: string, path: string, size: (typeof SIZES)[number]): Promise<void> {
  await page.setViewportSize({ width: size.width, height: size.height });
  await page.goto(`${BASE}${path}`, { waitUntil: 'networkidle' });
  await page.waitForTimeout(400);
  await page.screenshot({ path: join(out, `${name}-${size.name}.png`), fullPage: true });
}

async function main(): Promise<void> {
  mkdirSync(out, { recursive: true });
  // `--lang` and not just the context's `locale`: Chromium renders
  // `<input type="date">` in the browser's UI language, so without this a
  // Spanish app is captured showing 09/19/2026 and the screenshot lies.
  const browser = await chromium.launch({ args: ['--lang=es-ES'] });
  const context = await browser.newContext({ colorScheme: 'light', locale: 'es-ES' });
  const page = await context.newPage();

  const ownerPaymentWithExtra = process.env.OWNER_PAYMENT ?? '';
  const clientPendingPayment = process.env.CLIENT_PENDING_PAYMENT ?? '';

  await login(page, 'owner');
  for (const size of SIZES) {
    await shoot(page, 'owner-panel', '/panel', size);
    await shoot(page, 'owner-calendario', '/calendario', size);
    await shoot(page, 'owner-cuotas', '/semanas', size);
    await shoot(page, 'owner-pagos', '/pagos', size);
    await shoot(page, 'owner-registrar-pago', '/pagos/nuevo', size);
    if (ownerPaymentWithExtra) await shoot(page, 'owner-pago-detalle', `/pagos/${ownerPaymentWithExtra}`, size);
    await shoot(page, 'owner-extras', '/finanzas/extras', size);
  }
  await logout(page, '/ajustes');

  await login(page, 'cliente');
  for (const size of SIZES) {
    await shoot(page, 'client-panel', '/cliente', size);
    await shoot(page, 'client-cuotas', '/cliente/semanas', size);
    await shoot(page, 'client-pagos', '/cliente/pagos', size);
    if (clientPendingPayment) await shoot(page, 'client-confirmar', `/cliente/pagos/${clientPendingPayment}/confirmar`, size);
  }
  await logout(page, '/cliente/perfil');

  await browser.close();
  process.stdout.write(`✓ screenshots in ${out}\n`);
}

main().catch((error) => {
  process.stderr.write(`${error instanceof Error ? error.stack ?? error.message : String(error)}\n`);
  process.exit(1);
});
