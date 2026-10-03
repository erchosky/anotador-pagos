import { expect, test } from '@playwright/test';
import { CLIENT_STATE, OWNER_STATE } from './helpers';

/**
 * Typing a private URL must yield nothing (§208). These assert on responses and
 * on rendered HTML, because "no data in the payload" is the actual requirement,
 * not "no link in the menu".
 */
const PRIVATE_PAGES = [
  '/panel',
  '/calendario',
  '/finanzas',
  '/finanzas/cuentas',
  '/finanzas/gastos',
  '/pagos',
  '/informes',
  '/informes/cierre',
  '/actividad',
  '/ajustes',
  '/ajustes/personas',
  '/ajustes/categorias',
  '/vista-cliente',
  '/semanas',
];

const PRIVATE_EXPORTS = [
  '/api/exportar/finanzas',
  '/api/exportar/libro',
  '/api/exportar/csv?vista=movimientos',
  '/api/exportar/copia',
];

test.describe('CLIENT cannot reach the private side', () => {
  test.use({ storageState: CLIENT_STATE });

  for (const path of PRIVATE_PAGES) {
    test(`is sent away from ${path}`, async ({ page }) => {
      await page.goto(path);
      await expect(page).toHaveURL(/\/cliente/);
    });
  }

  test('gets no private figures in any page payload', async ({ page }) => {
    for (const path of PRIVATE_PAGES.slice(0, 6)) {
      const response = await page.request.get(path);
      const body = await response.text();
      expect(body, `${path} no debe contener finanzas privadas`).not.toContain('Saldo total');
      expect(body).not.toContain('Disponible por fuente');
      expect(body).not.toContain('Conciliar');
    }
  });

  for (const path of PRIVATE_EXPORTS) {
    test(`is refused ${path}`, async ({ page }) => {
      const response = await page.request.get(path);
      expect(response.status()).toBe(403);
    });
  }

  test('may download the professional report', async ({ page }) => {
    const response = await page.request.get('/api/exportar/informe-mensual');
    expect(response.status()).toBe(200);
    expect(response.headers()['content-type']).toContain('application/pdf');
  });
});

test.describe('OWNER is sent to its own side', () => {
  test.use({ storageState: OWNER_STATE });

  for (const path of ['/cliente', '/cliente/semanas', '/cliente/avisos', '/cliente/perfil']) {
    test(`is redirected away from ${path}`, async ({ page }) => {
      await page.goto(path);
      await expect(page).toHaveURL(/\/panel$/);
    });
  }
});

test.describe('a visitor with no session', () => {
  test.use({ storageState: { cookies: [], origins: [] } });

  for (const path of ['/panel', '/cliente', '/finanzas', '/semanas']) {
    test(`is sent to the login screen from ${path}`, async ({ page }) => {
      await page.goto(path);
      // …and the login screen remembers where they were going, so a link sent
      // by message survives the round trip.
      await expect(page).toHaveURL(`/entrar?next=${encodeURIComponent(path)}`);
    });
  }

  test('finds no invitation route at all: invitations are OUT OF V1', async ({ page }) => {
    const response = await page.goto('/invitacion/cualquier-token');
    expect(response?.status()).toBe(404);
    await expect(page.getByLabel('Contraseña')).toHaveCount(0);
  });

  // `/\host` passes a «starts with / but not //» check, and a browser reads the
  // backslash as a slash: the login used to bounce to another site. Every
  // vector is covered by `internal-path.test.ts`; this is the one that proves
  // it end to end — encoded, because Next decodes it before answering. One
  // login as the OWNER only: the login rate limit is five per account and
  // address, and other specs sign in as the CLIENT.
  test('is never sent off-site after signing in', async ({ page }) => {
    await page.goto(`/entrar?next=${encodeURIComponent('/%5Cevil.example')}`);
    await page.getByLabel('Usuario').fill('owner');
    await page.getByLabel('Contraseña').fill('desarrollo-local-2026');
    await page.getByRole('button', { name: 'Entrar' }).click();
    // An unusable `next` is dropped: the OWNER lands at home, on this origin.
    await expect(page).toHaveURL(/^http:\/\/localhost:\d+\/panel$/, { timeout: 15_000 });
  });

  test('finds no landing page, only a way in', async ({ page }) => {
    await page.goto('/');
    await expect(page).toHaveURL(/\/entrar$/);
    await expect(page.getByRole('button', { name: 'Entrar' })).toBeVisible();
    await expect(page.getByText('Crear cuenta')).toHaveCount(0);
  });
});
