import { expect, test } from '@playwright/test';
import { CLIENT_STATE, OWNER_STATE, openForm, submitPayment } from './helpers';
import { releasePayments } from './fixture';

/**
 * The V1 surface: two fixed accounts, payments recorded by the OWNER after the
 * money arrived, confirmations as optional evidence afterwards. Invitations
 * and payment proposals are OUT OF V1 — their routes are gone and nothing in
 * the interface names them.
 */
const recorded: string[] = [];

test.afterEach(async () => {
  await releasePayments(recorded.splice(0));
});

test.describe('OWNER', () => {
  test.use({ storageState: OWNER_STATE });

  test('/pagos/nuevo has one primary action, «Registrar pago», and no proposal button', async ({ page }) => {
    await openForm(page, '/pagos/nuevo');
    await expect(page.getByTestId('record-payment')).toHaveText(/Registrar pago/);
    await expect(page.getByTestId('propose-payment')).toHaveCount(0);
    await expect(page.getByText(/para que lo confirme/)).toHaveCount(0);
    await expect(page.getByText(/Registrar sin confirmar/)).toHaveCount(0);
    expect(await page.getByRole('button', { name: /Registrar/ }).count()).toBe(1);
  });

  test('offers no transfer between accounts anywhere, and the route is gone', async ({ page }) => {
    await page.goto('/finanzas');
    await expect(page.getByRole('link', { name: /Transferir/ })).toHaveCount(0);
    await page.goto('/panel');
    await page.getByRole('button', { name: 'Registrar' }).first().click();
    await expect(page.getByRole('link', { name: 'Registrar gasto' })).toBeVisible();
    await expect(page.getByRole('link', { name: /Transferir/ })).toHaveCount(0);
    const response = await page.goto('/finanzas/transferencias/nueva');
    expect(response?.status()).toBe(404);
  });

  test('recording lands on the payment, where a confirmation can be asked for afterwards', async ({ page }) => {
    await openForm(page, '/pagos/nuevo');
    await page.getByLabel('Importe').fill('75');
    await page.getByLabel('Método').selectOption({ label: 'Efectivo' });
    await expect(page.getByText('Este pago cubrirá')).toBeVisible();
    await submitPayment(page);
    await page.waitForURL(/\/pagos\/[0-9a-f-]{36}$/);
    recorded.push(page.url().split('/').pop()!);
    await expect(page.locator('header').getByText('Registrado')).toBeVisible();
    await expect(page.getByRole('button', { name: 'Solicitar confirmación' })).toBeVisible();
  });

  test('/pagos and /panel do not mention proposals', async ({ page }) => {
    for (const path of ['/pagos', '/panel']) {
      await page.goto(path);
      await expect(page.getByTestId('proposal-list')).toHaveCount(0);
      await expect(page.getByText(/propuest/i)).toHaveCount(0);
    }
  });

  test('Ajustes → Personas shows the two accounts and no way to invite', async ({ page }) => {
    await page.goto('/ajustes/personas');
    await expect(page.getByText('Propietario')).toBeVisible();
    await expect(page.getByText('Cliente', { exact: true }).first()).toBeVisible();
    await expect(page.getByText(/invitaci/i)).toHaveCount(0);
    await expect(page.getByRole('button', { name: /invitar|crear|revocar/i })).toHaveCount(0);
    await expect(page.getByLabel(/correo|email/i)).toHaveCount(0);
  });
});

test.describe('CLIENT', () => {
  test.use({ storageState: CLIENT_STATE });

  test('sees no proposal language anywhere, and the proposal route is gone', async ({ page }) => {
    for (const path of ['/cliente', '/cliente/pagos', '/cliente/avisos']) {
      await page.goto(path);
      await expect(page.getByTestId('client-proposals')).toHaveCount(0);
      await expect(page.getByText(/propuest/i)).toHaveCount(0);
    }
    const response = await page.goto('/cliente/pagos/propuestas/00000000-0000-4000-8000-000000000000');
    expect(response?.status()).toBe(404);
  });
});

test('the invitation route is gone for everyone', async ({ page }) => {
  const response = await page.goto('/invitacion/abcdefghijklmnopqrstuvwxyz0123456789ABCDEFG');
  expect(response?.status()).toBe(404);
});
