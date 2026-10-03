import { expect, test } from '@playwright/test';
import { CLIENT_B_STATE, CLIENT_STATE, OWNER_STATE } from './helpers';
import { seedIds } from './fixture';

/**
 * Final QA §18: what the browser shows for money whose day is not known, what
 * a CLIENT can and cannot reach of another CLIENT, and that a private receipt
 * is neither listed nor served.
 */
let ids: Awaited<ReturnType<typeof seedIds>>;
test.beforeAll(async () => {
  ids = await seedIds();
});

test.describe('historical money · OWNER', () => {
  test.use({ storageState: OWNER_STATE });

  test('a month total shows its month, never a day, and offers no refund', async ({ page }) => {
    await page.goto(`/pagos/${ids.monthTotal}`);
    await expect(page.getByText('Total histórico del mes')).toBeVisible();
    await expect(page.getByText(/^Mayo de 2026/)).toBeVisible();
    await expect(page.getByTestId('payment-date-precision')).toContainText('Día exacto no disponible');
    await expect(page.locator('body')).not.toContainText(/31 de mayo|31\/05\/2026/);
    await expect(page.getByRole('button', { name: /Reembolsar/ })).toHaveCount(0);
    await expect(page.getByRole('button', { name: 'Anular pago' })).toBeVisible();
    await expect(page.getByRole('button', { name: /Solicitar confirmación/ })).toHaveCount(0);
    await expect(page.getByRole('button', { name: /Cambiar reparto/ })).toHaveCount(0);
  });

  test('an individual payment with only its month known keeps the refund, not the day', async ({ page }) => {
    await page.goto(`/pagos/${ids.monthOnly}`);
    await expect(page.getByText('Pago histórico', { exact: true })).toBeVisible();
    await expect(page.getByText(/^Abril de 2026/)).toBeVisible();
    await expect(page.locator('body')).not.toContainText(/30 de abril|30\/04\/2026/);
    await expect(page.getByRole('button', { name: /Reembolsar/ })).toBeVisible();
  });

  test('the list says the same', async ({ page }) => {
    await page.goto('/pagos');
    await page.waitForLoadState('networkidle');
    // A table row on a desktop, a link row on a phone; only one is visible.
    const row = page.locator('tr, a', { hasText: 'Histórico · total del mes' }).filter({ visible: true }).first();
    await expect(row).toBeVisible();
    await expect(row).toContainText('may 2026');
    await expect(row).not.toContainText('31/05');
  });
});

test.describe('historical money · CLIENT', () => {
  test.use({ storageState: CLIENT_STATE });

  test('sees the month, the note, and a total that is not a payment', async ({ page }) => {
    await page.goto(`/cliente/pagos/${ids.monthTotal}`);
    await page.waitForLoadState('networkidle');
    await expect(page.getByText(/^Mayo de 2026/).first()).toBeVisible();
    await expect(page.getByText(/Día exacto no disponible/).first()).toBeVisible();
    await expect(page.getByText(/Total de ese mes por este método/)).toBeVisible();
    await expect(page.locator('body')).not.toContainText(/31 de mayo|31\/05\/2026/);
    await expect(page.getByRole('link', { name: /Revisar y confirmar/ })).toHaveCount(0);
  });
});

test.describe('a private receipt', () => {
  test.use({ storageState: CLIENT_STATE });

  test('is not listed for the CLIENT, while the shared one is; the file route refuses an unsigned request', async ({ page, request }) => {
    await page.goto(`/cliente/pagos/${ids.paymentA}`);
    await page.waitForLoadState('networkidle');
    await expect(page.getByText('recibo-compartido.png')).toBeVisible();
    await expect(page.getByText('nota-privada.png')).toHaveCount(0);

    const forged = await request.get(`/api/archivos/${ids.privateReceiptPath}?exp=${Date.now() + 60_000}&sig=0000`);
    expect(forged.status()).toBe(403);
    const naked = await request.get(`/api/archivos/${ids.privateReceiptPath}`);
    expect(naked.status()).toBe(403);
  });
});

test.describe('CLIENT B against CLIENT A', () => {
  test.use({ storageState: CLIENT_B_STATE });

  test('sees only its own world and reaches nothing of A by URL', async ({ page }) => {
    await page.goto('/cliente');
    await expect(page.getByRole('heading', { name: /Hola, Bea/ })).toBeVisible();
    await expect(page.locator('body')).not.toContainText('Álex');

    for (const path of [`/cliente/pagos/${ids.paymentA}`, `/cliente/semanas/${ids.periodA}`, `/cliente/pagos/${ids.monthTotal}`]) {
      await page.goto(path);
      // The not-found page (streamed inside the shell, so the status is the
      // shell's), never A's content and never a crash.
      await expect(page.getByText('Esta página no existe'), path).toBeVisible();
      const body = await page.locator('body').innerText();
      expect(body).not.toContain('recibo-compartido.png');
      expect(body).not.toContain('Trabajo realizado');
    }

    await page.goto('/cliente/pagos');
    await page.waitForLoadState('networkidle');
    await expect(page.locator('body')).not.toContainText('may 2026');
    await expect(page.locator('body')).toContainText('90,00 €');
  });
});
