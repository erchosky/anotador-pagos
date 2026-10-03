import { expect, test } from '@playwright/test';
import { CLIENT, CLIENT_STATE, expectNoHorizontalOverflow, signIn } from './helpers';

/** The CLIENT's whole world (§207). */
test.describe('CLIENT', () => {
  test.use({ storageState: CLIENT_STATE });

  test('sees where it stands in plain words on arrival', async ({ page }) => {
    await page.goto('/cliente');

    await expect(page.getByRole('heading', { name: /Hola,/ })).toBeVisible();
    // One humane headline, then the coverage in dates.
    await expect(page.getByText(/Estás al día|cuotas? vencidas?/).first()).toBeVisible();
    // The status line under the greeting: one tone, and a way to act unless all is well.
    const status = page.getByTestId('client-status');
    await expect(status).toBeVisible();
    const tone = await status.getAttribute('data-tone');
    expect(['warning', 'accent', 'positive']).toContain(tone);
    if (tone !== 'positive') await expect(status.getByRole('link')).toBeVisible();
    await expect(page.getByText('Pagado hasta')).toBeVisible();
    await expect(page.getByRole('link', { name: 'Ver el calendario' })).toBeVisible();
    await expect(page.getByText('Pagado', { exact: true }).first()).toBeVisible();
    await expect(page.getByText('Pendiente', { exact: true }).first()).toBeVisible();
    await expectNoHorizontalOverflow(page);
  });

  test('opens a published week and reads the work', async ({ page }) => {
    await page.goto('/cliente/semanas');

    const weeks = page.getByRole('link', { name: /–/ });
    await expect(weeks.first()).toBeVisible();
    await weeks.first().click();

    await expect(page).toHaveURL(/\/cliente\/semanas\/[0-9a-f-]{36}$/);
    await expect(page.getByText('Trabajo realizado')).toBeVisible();
    await expect(page.getByText('Importe')).toBeVisible();
    await expectNoHorizontalOverflow(page);
  });

  test('comments and reacts on a published week', async ({ page }) => {
    await page.goto('/cliente/semanas');
    await page.getByRole('link', { name: /–/ }).first().click();

    const comment = `Gracias por el resumen ${Date.now()}`;
    await page.getByLabel('Comentario').fill(comment);
    await page.getByRole('button', { name: 'Comentar' }).click();
    await expect(page.getByText(comment)).toBeVisible();

    const reaction = page.getByRole('button', { name: 'Reaccionar con 👍' });
    await reaction.click();
    await expect(reaction).toHaveAttribute('aria-pressed', 'true');
  });

  test('downloads its own monthly report', async ({ page }) => {
    await page.goto('/cliente');
    const download = page.waitForEvent('download');
    await page.getByRole('link', { name: /Descargar el informe del mes/ }).click();
    const file = await download;
    expect(file.suggestedFilename()).toMatch(/^informe-\d{4}-\d{2}\.pdf$/);
  });

  test('can change its own name', async ({ page }) => {
    await page.goto('/cliente/perfil');
    await page.getByLabel('Tu nombre').fill('Álex Cliente');
    await page.getByRole('button', { name: 'Guardar' }).click();
    await expect(page.getByRole('heading', { name: 'Perfil' })).toBeVisible();
  });

  test('signs in through the login screen', async ({ browser, baseURL }) => {
    // Playwright applies the project's `use` options — including the stored
    // session — as defaults for `browser.newContext()`, so the state has to be
    // cleared explicitly to reach the login form at all.
    const context = await browser.newContext({ baseURL, storageState: { cookies: [], origins: [] } });
    const page = await context.newPage();

    // The email is not a way in, and a wrong handle gets the same answer a
    // wrong password would — nothing here says whether an account exists.
    await page.goto('/entrar');
    await page.getByLabel('Usuario').fill('cliente@local.test');
    await page.getByLabel('Contraseña').fill(CLIENT.password);
    await page.getByRole('button', { name: 'Entrar' }).click();
    await expect(page.getByText('Usuario o contraseña incorrectos.')).toBeVisible();

    await page.getByLabel('Usuario').fill('nadie');
    await page.getByLabel('Contraseña').fill(CLIENT.password);
    await page.getByRole('button', { name: 'Entrar' }).click();
    await expect(page.getByText('Usuario o contraseña incorrectos.')).toBeVisible();

    await signIn(page, CLIENT);
    await expect(page).toHaveURL(/\/cliente$/);

    // And out again: «Salir» releases this browser's push subscription first
    // (best effort, bounded) and then ends the session; a private page is
    // unreachable afterwards.
    await page.goto('/cliente/perfil');
    await page.getByRole('button', { name: 'Salir' }).click();
    await expect(page).toHaveURL(/\/entrar/);
    await page.goto('/cliente');
    await expect(page).toHaveURL(/\/entrar/);

    await context.close();
  });
});
