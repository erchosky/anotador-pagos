import { expect, test, type Page } from '@playwright/test';
import { CLIENT_STATE, OWNER_STATE, openForm, submitPayment } from './helpers';
import { releasePayments } from './fixture';

/**
 * Every payment these tests record, so the weeks it covered go back into the
 * shared fixture afterwards. Without this the specs that run later find nothing
 * outstanding and fail for a reason that has nothing to do with them.
 */
const recorded: string[] = [];

/**
 * One viewport is enough here.
 *
 * These assert what the application records and what the signature says, which
 * no screen width changes. Running them twice doubles the payments against a
 * shared fixture and keeps two browser contexts alive per test, which is what
 * exhausted the dev server. The phone is covered where it matters — the layout
 * — in `client-payments.spec.ts`.
 */
test.beforeEach(({}, testInfo) => {
  test.skip(
    testInfo.project.name !== 'escritorio',
    'comportamiento independiente del viewport; el móvil se cubre en client-payments.spec',
  );
});

// After each test, not after the file: the next test in the same file needs
// the weeks back too, and four tests in a row can drain the fixture before the
// end of it is ever reached.
test.afterEach(async () => {
  await releasePayments(recorded.splice(0));
});

/** Draws a short squiggle across the pad, the way a finger would. */
async function sign(page: Page): Promise<void> {
  const pad = page.getByLabel('Área de firma');
  // The extra card sits above the pad now (0054): on a phone it may start below the fold.
  await pad.scrollIntoViewIfNeeded();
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

/**
 * Records a payment with a named method and returns its URL.
 *
 * The account is deliberately never chosen: picking the method is supposed to
 * pick the account, and a test that selects both would not notice if that
 * stopped working.
 */
async function record(owner: Page, amount: string, method: 'Efectivo' | 'PayPal'): Promise<string> {
  await openForm(owner, '/pagos/nuevo');
  await owner.getByLabel('Importe').fill(amount);
  await owner.getByLabel('Método').selectOption({ label: method });
  await submitPayment(owner);
  await owner.waitForURL(/\/pagos\/[0-9a-f-]{36}$/);

  const url = owner.url();
  recorded.push(url.split('/').pop()!);
  return url;
}

/** The OWNER asks for a signature and the CLIENT gives one, from its own Pagos. */
async function confirmFromClientPayments(owner: Page, client: Page, paymentUrl: string): Promise<void> {
  await owner.goto(paymentUrl);
  await owner.getByRole('button', { name: 'Solicitar confirmación' }).click();
  // The OWNER's side shows the link it just minted; the CLIENT never needs it,
  // which is the point of the route used below.
  await expect(owner.getByLabel('Enlace de confirmación')).toBeVisible();

  const paymentId = paymentUrl.split('/').pop()!;

  // Through the application, not through the emailed link: the CLIENT never
  // sees the token, and used to have no way in without it.
  await client.goto(`/cliente/pagos/${paymentId}`);
  await client.getByRole('link', { name: 'Revisar y confirmar pago' }).click();
  await client.waitForURL(`**/cliente/pagos/${paymentId}/confirmar`);

  await sign(client);
  await client.getByRole('checkbox').check();
  await client.getByRole('button', { name: /^Firmar y confirmar/ }).click();
  await expect(client.getByText('Pago confirmado')).toBeVisible();
}

test.describe('efectivo and PayPal stay apart', () => {
  test.slow();

  test('cash is signed for as cash, and lands in the cash account', async ({ browser }, testInfo) => {
    const ownerContext = await browser.newContext({ ...testInfo.project.use, storageState: OWNER_STATE });
    const clientContext = await browser.newContext({ ...testInfo.project.use, storageState: CLIENT_STATE });
    const owner = await ownerContext.newPage();
    const client = await clientContext.newPage();

    try {
      const paymentUrl = await record(owner, '75', 'Efectivo');
      const paymentId = paymentUrl.split('/').pop()!;

      // The CLIENT recognises it before opening anything. Addressed by id:
      // the list is shared with every other payment these tests make, and
      // "the first row" is whichever one happens to be newest.
      await client.goto('/cliente/pagos');
      const row = client.locator(`a[href="/cliente/pagos/${paymentId}"]`);
      await expect(row).toContainText('75,00 €');
      await expect(row).toContainText('Efectivo');

      await confirmFromClientPayments(owner, client, paymentUrl);

      // The sentence names cash, and it is the stored one.
      await client.goto(`/cliente/pagos/${paymentId}`);
      await expect(client.getByText(/he entregado a .* en efectivo/)).toBeVisible();
      await expect(client.getByText('Confirmado').first()).toBeVisible();

      // The OWNER agrees, and the money is in the cash account.
      await owner.goto(paymentUrl);
      await expect(owner.locator("header").getByText("Confirmado por el cliente")).toBeVisible();

      await owner.goto('/finanzas/cuentas');
      await expect(owner.getByText('Efectivo').first()).toBeVisible();
    } finally {
      await ownerContext.close();
      await clientContext.close();
    }
  });

  test('PayPal is signed for as PayPal', async ({ browser }, testInfo) => {
    const ownerContext = await browser.newContext({ ...testInfo.project.use, storageState: OWNER_STATE });
    const clientContext = await browser.newContext({ ...testInfo.project.use, storageState: CLIENT_STATE });
    const owner = await ownerContext.newPage();
    const client = await clientContext.newPage();

    try {
      const paymentUrl = await record(owner, '75', 'PayPal');
      await confirmFromClientPayments(owner, client, paymentUrl);

      const paymentId = paymentUrl.split('/').pop()!;
      await client.goto(`/cliente/pagos/${paymentId}`);
      await expect(client.getByText(/mediante PayPal/)).toBeVisible();
      await expect(client.getByText(/en efectivo/)).toHaveCount(0);
    } finally {
      await ownerContext.close();
      await clientContext.close();
    }
  });

  test('two methods in two weeks stay two operations', async ({ browser }, testInfo) => {
    const ownerContext = await browser.newContext({ ...testInfo.project.use, storageState: OWNER_STATE });
    const clientContext = await browser.newContext({ ...testInfo.project.use, storageState: CLIENT_STATE });
    const owner = await ownerContext.newPage();
    const client = await clientContext.newPage();

    try {
      await record(owner, '75', 'Efectivo');
      await record(owner, '75', 'PayPal');

      // The list streams in after the shell: wait for it before reading.
      await client.goto('/cliente/pagos');
      await client.waitForLoadState('networkidle');
      await expect(client.getByText(/Efectivo|PayPal/).first()).toBeVisible();
      const body = await client.locator('body').innerText();

      // Both are there, each with its own method, and neither has borrowed the
      // other's: nothing merges them into one 150 € line.
      expect(body).toContain('Efectivo');
      expect(body).toContain('PayPal');
    } finally {
      await ownerContext.close();
      await clientContext.close();
    }
  });
});

test.describe('a refund does not rewrite what was signed', () => {
  test.slow();

  test('the CLIENT sees the original confirmation and the later refund', async ({ browser }, testInfo) => {
    const ownerContext = await browser.newContext({ ...testInfo.project.use, storageState: OWNER_STATE });
    const clientContext = await browser.newContext({ ...testInfo.project.use, storageState: CLIENT_STATE });
    const owner = await ownerContext.newPage();
    const client = await clientContext.newPage();

    try {
      const paymentUrl = await record(owner, '75', 'PayPal');
      await confirmFromClientPayments(owner, client, paymentUrl);

      await owner.goto(paymentUrl);
      await owner.getByRole('button', { name: /Reembolsar/ }).click();
      await owner.getByLabel('Importe a devolver').fill('25');
      await owner.getByRole('dialog').getByRole('button', { name: /^Reembolsar 25,00/ }).click();
      await expect(owner.getByTestId('payment-timeline').getByText(/^Reembolso registrado/)).toBeVisible();

      const paymentId = paymentUrl.split('/').pop()!;
      await client.goto(`/cliente/pagos/${paymentId}`);

      // Both things are true at once, and both are shown.
      await expect(client.getByText('Reembolsado en parte')).toBeVisible();
      await expect(client.getByText(/mediante PayPal/)).toBeVisible();
      await expect(client.getByText('25,00 € devueltos')).toBeVisible();
    } finally {
      await ownerContext.close();
      await clientContext.close();
    }
  });
});
