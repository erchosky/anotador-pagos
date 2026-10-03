import { expect, test, type Page } from '@playwright/test';
import { CLIENT_STATE, OWNER_STATE, expectNoHorizontalOverflow, openForm } from './helpers';

const SHOTS = process.env['E2E_SHOTS'];

async function shot(page: Page, name: string, project: string): Promise<void> {
  if (SHOTS) await page.screenshot({ path: `${SHOTS}/${project}-${name}.png`, fullPage: true });
}

/** Draws a short squiggle across the pad, the way a finger would. */
async function sign(page: Page): Promise<void> {
  const pad = page.getByLabel('Área de firma');
  // Centred, so the sticky action bar at the bottom of a phone never sits on top of it.
  await pad.evaluate((element) => element.scrollIntoView({ block: 'center' }));
  const box = await pad.boundingBox();
  expect(box, 'el área de firma debe estar visible').not.toBeNull();
  const { x, y, width, height } = box!;
  await page.mouse.move(x + width * 0.2, y + height * 0.6);
  await page.mouse.down();
  for (const step of [0.3, 0.4, 0.5, 0.6, 0.7]) {
    await page.mouse.move(x + width * step, y + height * (step % 0.2 === 0 ? 0.4 : 0.7));
  }
  await page.mouse.up();
}

function isoDaysAgo(days: number): string {
  const now = new Date(new Date().toLocaleString('en-US', { timeZone: 'Europe/Madrid' }));
  now.setDate(now.getDate() - days);
  return `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`;
}

/**
 * Days not charged, end to end (0059): the OWNER writes the ticket, the CLIENT
 * signs it from their home screen, the OWNER sees it signed and finally
 * annuls it, which leaves the shared seed as it was for the next project.
 */
test('unos días se cancelan, se firman y se anulan', async ({ browser }, testInfo) => {
  test.slow();
  const project = testInfo.project.name;

  const ownerContext = await browser.newContext({ ...testInfo.project.use, storageState: OWNER_STATE });
  const owner = await ownerContext.newPage();

  // The last three days up to today: always days of a month that has started.
  const from = isoDaysAgo(2);
  const to = isoDaysAgo(0);
  await openForm(owner, `/dias-cancelados/nuevo?desde=${from}&hasta=${to}`);
  await expect(owner.getByRole('heading', { name: 'Cancelar días' })).toBeVisible();
  await expect(owner.getByTestId('day-cancellation-lines')).toBeVisible();

  const submit = owner.getByTestId('day-cancellation-submit');
  await expect(submit).toBeDisabled(); // no reason yet
  await owner.getByLabel('Motivo').fill('Estaba malo');
  await expect(submit).toBeEnabled();
  await expectNoHorizontalOverflow(owner);
  await shot(owner, '1-form', project);
  await submit.click();

  await owner.waitForURL(/\/dias-cancelados\/[0-9a-f-]{36}$/);
  const ownerTicketUrl = owner.url();
  await expect(owner.getByTestId('day-cancellation-ticket')).toContainText('Pendiente de firma');
  await expect(owner.getByTestId('day-cancellation-ticket')).toContainText('Estaba malo');
  await shot(owner, '2-owner-pending', project);

  // ---- the CLIENT ----------------------------------------------------------
  const clientContext = await browser.newContext({ ...testInfo.project.use, storageState: CLIENT_STATE });
  const client = await clientContext.newPage();
  await client.goto('/cliente');
  const card = client.getByTestId('client-pending-day-cancellation').first();
  await expect(card).toContainText('Estaba malo');
  await shot(client, '3-client-home', project);
  await card.getByRole('link', { name: 'Revisar y firmar' }).click();

  await expect(client.getByTestId('day-cancellation-statement')).toContainText('no me cobra');
  const signButton = client.getByTestId('day-cancellation-sign');
  await expect(signButton).toBeDisabled();
  await sign(client);
  await client.getByRole('checkbox').check();
  await expect(signButton).toBeEnabled();
  await expectNoHorizontalOverflow(client);
  await shot(client, '4-client-sign', project);
  await signButton.click();

  await expect(client.getByTestId('day-cancellation-ticket')).toContainText('Firmado');
  await expect(client.getByText('Estos días ya están descontados de tus cuotas.')).toBeVisible();
  await shot(client, '5-client-signed', project);

  // ---- back to the OWNER ---------------------------------------------------
  await owner.goto(ownerTicketUrl);
  await expect(owner.getByTestId('day-cancellation-ticket')).toContainText('Firmado');
  await expect(owner.getByRole('img', { name: /Firma de/ })).toBeVisible();
  await shot(owner, '6-owner-signed', project);

  await owner.getByRole('button', { name: 'Anular estos días cancelados' }).click();
  await owner.getByLabel('Motivo').fill('Prueba automática');
  await owner.getByRole('button', { name: 'Anular y volver a cobrar' }).click();
  await expect(owner.getByTestId('day-cancellation-ticket')).toContainText('Anulado');

  await client.goto(new URL(ownerTicketUrl).pathname.replace('/dias-cancelados', '/cliente/dias-cancelados'));
  await expect(client.getByText('Estos días se han vuelto a cobrar')).toBeVisible();

  await clientContext.close();
  await ownerContext.close();
});
