import { expect, type Page } from '@playwright/test';

export const OWNER_STATE = 'tests/e2e/.auth/owner.json';
export const CLIENT_STATE = 'tests/e2e/.auth/client.json';
export const CLIENT_B_STATE = 'tests/e2e/.auth/client-b.json';

export const OWNER = { username: 'owner', password: 'desarrollo-local-2026' };
export const CLIENT = { username: 'cliente', password: 'desarrollo-local-2026' };

/** Only for the test that exercises the login screen itself. */
export async function signIn(page: Page, who: { username: string; password: string }): Promise<void> {
  await page.goto('/entrar');
  await page.getByLabel('Usuario').fill(who.username);
  await page.getByLabel('Contraseña').fill(who.password);
  await page.getByRole('button', { name: 'Entrar' }).click();
  await page.waitForURL((url) => !url.pathname.startsWith('/entrar'));
}

/** Nothing on this page may scroll sideways (§200). */
export async function expectNoHorizontalOverflow(page: Page): Promise<void> {
  const overflows = await page.evaluate(
    () => document.documentElement.scrollWidth > document.documentElement.clientWidth + 1,
  );
  expect(overflows, 'la página no debe desplazarse en horizontal').toBe(false);
}

/**
 * Opens a form and waits until it is hydrated.
 *
 * Every route group streams a loading skeleton first, so `load` can fire
 * before React has attached its handlers. Typing into a controlled input in
 * that window leaves the DOM value set and the component state empty — the
 * allocation preview would then never fire. Waiting for the network to go
 * quiet is the cheapest signal that hydration has finished.
 */
export async function openForm(page: Page, path: string): Promise<void> {
  await page.goto(path);
  await page.waitForLoadState('networkidle');
}

/**
 * Submits the payment form, answering the warning if one appears.
 *
 * A payment that looks like one recorded a moment ago (same amount, same
 * method, within two days) or that overpays a week turns the button into
 * «Revisar y registrar» and asks once before recording. The suites record the
 * same 75 € several times in a row, so they meet that dialog by design; a test
 * that wants to assert on the warning itself does so explicitly.
 */
export async function submitPayment(page: Page): Promise<void> {
  // «Registrar pago»: the one action the form has (V1). A signed confirmation
  // is asked for afterwards, from the payment itself.
  const submit = page.getByTestId('record-payment');
  await expect(submit).toBeEnabled();
  await submit.click();
  await answerPaymentWarning(page);
}

/** Answers the duplicate/overpay warning if the form raised one. */
export async function answerPaymentWarning(page: Page): Promise<void> {
  const confirm = page.getByRole('dialog').getByRole('button', { name: /^Sí, registrar$/ });
  if (await confirm.isVisible({ timeout: 1500 }).catch(() => false)) {
    await confirm.click();
  }
}
