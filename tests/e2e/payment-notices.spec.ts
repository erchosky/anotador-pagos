import { expect, test } from '@playwright/test';
import { CLIENT_STATE, OWNER_STATE, expectNoHorizontalOverflow, openForm } from './helpers';

/**
 * «Ya te he pagado», end to end (0060): the CLIENT tells with a screenshot,
 * the OWNER sees it first thing on Inicio, opens it on the payment form and
 * turns it down with a reason the CLIENT then reads. Nothing is recorded, so
 * the shared seed is left as it was; each project uses its own amount so a
 * second run is never the same open notice twice.
 */
test('el cliente avisa de un pago y el titular lo ve y lo descarta', async ({ browser }, testInfo) => {
  test.slow();
  const cents = 100 + testInfo.workerIndex * 7 + testInfo.retry + (Date.now() % 97);
  const amount = `${Math.floor(cents / 100) + 3},${String(cents % 100).padStart(2, '0')}`;
  const reason = `No me ha llegado (${testInfo.project.name})`;

  const clientContext = await browser.newContext({ ...testInfo.project.use, storageState: CLIENT_STATE });
  const client = await clientContext.newPage();
  await client.goto('/cliente/pagos');
  await client.getByRole('link', { name: 'Ya he pagado' }).first().click();
  await client.waitForURL(/\/cliente\/pagos\/avisar$/);
  await client.waitForLoadState('networkidle');

  await client.getByLabel('Importe que has pagado').fill(amount);
  await client.getByLabel('Captura o justificante').setInputFiles('tests/e2e/fixtures/uno.png');
  await expectNoHorizontalOverflow(client);
  await client.getByTestId('notice-submit').click();
  await expect(client.getByText('Pendiente de registrar').first()).toBeVisible();

  // ---- the OWNER -----------------------------------------------------------
  const ownerContext = await browser.newContext({ ...testInfo.project.use, storageState: OWNER_STATE });
  const owner = await ownerContext.newPage();
  await owner.goto('/panel');
  const item = owner.getByRole('link').filter({ hasText: `dice que ha pagado ${amount}` });
  await expect(item).toContainText('con captura');
  const href = await item.getAttribute('href');
  await openForm(owner, href!);

  const card = owner.getByTestId('payment-notice');
  await expect(card).toBeVisible();
  await expect(card.getByRole('link', { name: 'Ver la captura' })).toBeVisible();
  await expectNoHorizontalOverflow(owner);
  await card.getByRole('button', { name: 'No me ha llegado' }).click();
  await card.getByLabel('Motivo').fill(reason);
  await card.getByRole('button', { name: 'Descartar el aviso' }).click();
  await expect(owner.getByTestId('payment-notice-closed')).toContainText(reason);
  await expect(owner.getByTestId('payment-notice')).toHaveCount(0);
  await expect(owner.getByLabel('Importe')).toHaveValue('');
  await owner.goto('/panel');
  await expect(owner.getByRole('link').filter({ hasText: `dice que ha pagado ${amount}` })).toHaveCount(0);

  // ---- back to the CLIENT --------------------------------------------------
  await client.goto('/cliente/pagos/avisar');
  await expect(client.getByText(`«${reason}»`)).toBeVisible();

  await ownerContext.close();
  await clientContext.close();
});
