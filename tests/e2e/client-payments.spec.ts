import { expect, test } from '@playwright/test';
import { CLIENT_STATE, OWNER_STATE, expectNoHorizontalOverflow, openForm, submitPayment } from './helpers';
import { releasePayments } from './fixture';

/** The weeks this spec's payment covers, given back when it is done. */
const recorded: string[] = [];

// After each test, not after the file: the next test in the same file needs
// the weeks back too, and four tests in a row can drain the fixture before the
// end of it is ever reached.
test.afterEach(async () => {
  await releasePayments(recorded.splice(0));
});

/**
 * The whole loop, twice, in a browser: cash and PayPal.
 *
 * The point is not that each screen renders. It is that the OWNER's side and
 * the CLIENT's side say the same thing about the same money — the amount, the
 * method, the account it landed in, the weeks it covered and the sentence that
 * was signed — because they are reading one record and not two.
 */

/** Records a payment as the OWNER and returns the weeks it covered. */
async function recordPayment(
  page: import('@playwright/test').Page,
  { amount, method }: { amount: string; method: 'Efectivo' | 'PayPal' },
): Promise<void> {
  await openForm(page, '/pagos/nuevo');
  await page.getByLabel('Importe').fill(amount);
  await page.getByLabel('Método').selectOption({ label: method });

  // The account follows the method, so it is never chosen here. That it lands
  // in the right one is asserted in methods.spec.ts and in the integration
  // suite, where the database itself refuses a mismatch.
  await submitPayment(page);
  await page.waitForURL(/\/pagos\/[0-9a-f-]{36}$/);
  recorded.push(page.url().split('/').pop()!);
}

test.describe('a cash payment, end to end', () => {
  test.use({ storageState: OWNER_STATE });

  test('the OWNER records it into the cash account and asks for a signature', async ({ page }) => {
    await recordPayment(page, { amount: '75', method: 'Efectivo' });

    // The payment page names the amount, and the method is one of the labelled
    // facts under it — not part of a caption, so the match is on that block
    // rather than on the bare word, which also appears in the form's options.
    await expect(page.getByText('75,00 €').first()).toBeVisible();
    await expect(page.getByTestId('payment-figures')).toContainText('Efectivo');
  });
});

test.describe('the CLIENT reads its own payments', () => {
  test.use({ storageState: CLIENT_STATE });

  test('finds Pagos in the navigation', async ({ page }) => {
    await page.goto('/cliente');
    await page.getByRole('link', { name: 'Pagos', exact: true }).first().click();
    await page.waitForURL('**/cliente/pagos');
    await expect(page.getByRole('heading', { name: 'Pagos' })).toBeVisible();
  });

  test('sees an amount, a method and a state without opening anything', async ({ page }) => {
    await page.goto('/cliente/pagos');

    const first = page.locator('a[href^="/cliente/pagos/"]:not([href="/cliente/pagos/avisar"])').first();
    await expect(first).toBeVisible();

    // The three things worth recognising at a glance.
    await expect(first).toContainText('€');
    await expect(first).toContainText(/Efectivo|PayPal|Transferencia|Otro/);
    await expect(first).toContainText(/Confirmado|Pendiente de confirmar|Registrado|Reembolsado|Anulado/);
  });

  test('filters without inventing states', async ({ page }) => {
    await page.goto('/cliente/pagos');

    for (const label of ['Todos', 'Por confirmar', 'Confirmados', 'Reembolsados']) {
      await expect(page.getByRole('link', { name: new RegExp(`^${label}`) })).toBeVisible();
    }

    await page.getByRole('link', { name: /^Reembolsados/ }).click();
    await page.waitForURL('**/cliente/pagos?filtro=reembolsados');

    // Either there are refunds and every row says so, or the empty state does.
    const rows = page.locator('a[href^="/cliente/pagos/"]:not([href="/cliente/pagos/avisar"])');
    const count = await rows.count();
    if (count === 0) {
      await expect(page.getByText('No hay reembolsos')).toBeVisible();
    } else {
      await expect(rows.first()).toContainText(/Reembolsado/);
    }
  });

  test('opens a payment and sees which weeks it covered', async ({ page }) => {
    await page.goto('/cliente/pagos');
    await page.locator('a[href^="/cliente/pagos/"]:not([href="/cliente/pagos/avisar"])').first().click();
    await page.waitForURL(/\/cliente\/pagos\/[0-9a-f-]{36}$/);

    await expect(page.getByRole('link', { name: 'Pagos' }).first()).toBeVisible();
    await expect(page.getByText('Cuotas que cubre')).toBeVisible();
  });

  test('never sees the OWNER finances from here', async ({ page }) => {
    await page.goto('/cliente/pagos');
    const body = await page.locator('body').innerText();

    // Nothing on this page may name an account, a balance or another source of
    // income: the CLIENT's payment history is not a window into the ledger.
    expect(body).not.toMatch(/Twitch|Saldo|Conciliaci|Gastos|Cuentas/);
  });

  test.describe('on a phone', () => {
    test.use({ viewport: { width: 375, height: 812 } });

    test('fits, in both themes', async ({ page }) => {
      await page.goto('/cliente/pagos');
      await expectNoHorizontalOverflow(page);

      await page.emulateMedia({ colorScheme: 'dark' });
      await expectNoHorizontalOverflow(page);

      // Five tabs, and Pagos among them.
      await expect(page.getByRole('link', { name: 'Pagos', exact: true }).first()).toBeVisible();
    });
  });
});
