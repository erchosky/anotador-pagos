import { expect, test } from '@playwright/test';
import { OWNER_STATE, expectNoHorizontalOverflow, openForm, submitPayment } from './helpers';
import { throwawayAccount } from './fixture';

/**
 * The OWNER's day (§206): write a week, publish it, get paid, spend some of it,
 * take a report out and close the month.
 */
test.describe('OWNER', () => {
  test.use({ storageState: OWNER_STATE });

  test('lands on a dashboard with the current week and the month', async ({ page }) => {
    await page.goto('/panel');
    // Unread notices ride in front of the tab's title (the seed leaves several).
    await expect(page).toHaveTitle(/^\(\d+\+?\) /);
    await expect(page.getByRole('heading', { name: /Hola,/ })).toBeVisible();
    await expect(page.getByText('Cuota actual', { exact: true })).toBeVisible();
    // The month card: week by week, never Σ due − Σ allocated (fix pack §1).
    await expect(page.getByText('Del mes', { exact: true })).toBeVisible();
    await expect(page.getByText('Pagado', { exact: true }).first()).toBeVisible();
    await expect(page.getByText('Pendiente', { exact: true }).first()).toBeVisible();
    await expect(page.getByTestId('month-received')).toBeVisible();
    await expectNoHorizontalOverflow(page);
  });

  test('writes a week, previews it and publishes it', async ({ page }) => {
    await page.goto('/semanas');
    // The most recent week that has no report yet. A desktop shows a table
    // (the badge in one cell, the week name as the link); a phone shows rows
    // that are links themselves.
    // Both layouts are in the DOM; only one is visible.
    const rowLink = page.locator('tr', { hasText: 'Sin informe' }).first().getByRole('link').first();
    const cardLink = page.getByRole('link', { name: /Sin informe/ }).first();
    await rowLink.or(cardLink).filter({ visible: true }).first().click();

    // List rows navigate on the client now, so wait for the detail to settle
    // before clicking on into the editor.
    await page.waitForURL(/\/semanas\/[0-9a-f-]{36}$/);
    await page.getByRole('link', { name: 'Escribir informe' }).first().click();
    await expect(page).toHaveURL(/\/editar$/);

    await page.getByLabel('Título de la cuota').fill('Semana de prueba E2E');
    await page.getByRole('button', { name: 'Añadir bloque' }).click();
    // The palette is a menu; its entries read "Texto · Un párrafo".
    await page.getByRole('menuitem', { name: /^Texto/ }).click();
    await page.getByLabel('Texto', { exact: true }).fill('He revisado la tienda y subido fotos nuevas.');

    // Preview shows the client's view of what is being written.
    await page.getByRole('button', { name: 'Vista previa como cliente' }).click();
    await expect(page.getByText('He revisado la tienda y subido fotos nuevas.')).toBeVisible();
    await page.getByRole('button', { name: 'Seguir editando' }).click();

    // Autosave: "Cambios pendientes" → "Guardando…" → "Guardado", no click needed.
    await expect(page.getByTestId('save-status')).toContainText(/Guardado/, { timeout: 15_000 });

    await page.getByRole('button', { name: /Publicar/ }).first().click();
    await expect(page.getByRole('button', { name: 'Retirar publicación' })).toBeVisible();
  });

  test('registers a payment and sees where it went', async ({ page }) => {
    await openForm(page, '/pagos/nuevo');

    await page.getByLabel('Importe').fill('150');
    // The allocation preview appears without saving anything.
    await expect(page.getByText('Este pago cubrirá', { exact: true })).toBeVisible();
    await expect(page.getByTestId('allocation-preview').locator('li', { hasText: '75,00' }).first()).toBeVisible();

    await submitPayment(page);
    await expect(page).toHaveURL(/\/pagos\/[0-9a-f-]{36}$/);
    await expect(page.getByText('Asignado a cuotas')).toBeVisible();
    await expect(page.getByRole('heading', { name: 'Aplicación del pago' })).toBeVisible();
    await expect(page.getByTestId('payment-timeline')).toBeVisible();
  });

  test('records an expense and shows which income funded it', async ({ page }) => {
    await page.goto('/finanzas/gastos/nuevo');

    // PayPal is where the client money lands, so it always has funds to spend.
    await page.getByLabel('Cuenta').selectOption({ label: 'PayPal' });
    await page.getByLabel('Importe').fill('20');

    // The funding breakdown is computed before anything is saved (§92): FIFO
    // names the actual source, whichever one currently holds the oldest money.
    const funding = page.locator('p', { hasText: 'De dónde sale el dinero' }).locator('xpath=../..');
    await expect(funding).toContainText('20,00 €');

    // Unique per run: both projects share one seeded database.
    const description = `Compra E2E ${Date.now()}`;
    await page.getByLabel('Descripción').fill(description);

    const submit = page.getByRole('button', { name: 'Registrar gasto' });
    await expect(submit).toBeEnabled();
    await submit.click();

    await expect(page).toHaveURL(/\/finanzas\/gastos$/, { timeout: 20_000 });
    await expect(page.getByText(description)).toBeVisible();
  });

  test('downloads the monthly report and the workbook', async ({ page }) => {
    await page.goto('/informes');

    const report = page.waitForEvent('download');
    await page.getByRole('link', { name: /Informe del mes/ }).click();
    const pdf = await report;
    expect(pdf.suggestedFilename()).toMatch(/^informe-\d{4}-\d{2}\.pdf$/);

    const workbook = page.waitForEvent('download');
    await page.getByRole('link', { name: /Libro completo/ }).click();
    const xlsx = await workbook;
    expect(xlsx.suggestedFilename()).toMatch(/\.xlsx$/);
  });

  test('closes a month and can reopen it', async ({ page }) => {
    await page.goto('/informes/cierre?mes=2026-07');
    await expect(page.getByText('PROFESIONAL')).toBeVisible();

    // Leave the month open whatever a previous run did with it.
    const reopenFirst = page.getByRole('button', { name: 'Reabrir' });
    if (await reopenFirst.isVisible()) {
      await reopenFirst.click();
      await page.getByRole('button', { name: 'Reabrir', exact: true }).click();
      await expect(page.getByText('Mes reabierto')).toBeVisible();
    }

    await page.getByRole('button', { name: /^Cerrar / }).click();
    await page.getByRole('button', { name: 'Sí, cerrar el mes' }).click();

    // Assert the state the page settles into, not the toast that flashes past.
    await expect(page.getByText('Cerrado el')).toBeVisible();
    await expect(page.getByRole('button', { name: 'Reabrir' })).toBeVisible();

    await page.getByRole('button', { name: 'Reabrir' }).click();
    await page.getByLabel('Motivo').fill('Faltaba un gasto');
    await page.getByRole('button', { name: 'Reabrir', exact: true }).click();
    await expect(page.getByRole('button', { name: /^Cerrar / })).toBeVisible();
  });

  test('sees the client view without leaving their own session', async ({ page }) => {
    await page.goto('/vista-cliente');
    await expect(page.getByText('Esto es exactamente lo que ve tu cliente.')).toBeVisible();
    await expect(page.getByText(/Pagado hasta|Estás al día|Has pagado/).first()).toBeVisible();
    // Read-only: no download link, no comment box.
    await expect(page.getByRole('link', { name: /Descargar el informe/ })).toHaveCount(0);
    await expectNoHorizontalOverflow(page);
  });

  test('switches the installments between the list and cards that read each report', async ({ page }) => {
    await page.goto('/semanas?estado=PAID');
    await expect(page.getByTestId('week-cards')).toHaveCount(0);
    await page.getByTestId('week-view').getByRole('link', { name: 'Tarjetas' }).click();
    // The view is a URL parameter: the filter survives the switch.
    await expect(page).toHaveURL(/estado=PAID/);
    await expect(page).toHaveURL(/vista=tarjetas/);
    const cards = page.getByTestId('week-cards');
    await expect(cards).toBeVisible();
    await expect(cards.getByText('Importe').first()).toBeVisible();
    await expectNoHorizontalOverflow(page);

    // The breakdown bar: a tap reads a segment and stays on the page (the card's link is underneath).
    const bar = cards.getByTestId('breakdown-bar').first();
    await expect(bar).toBeVisible();
    const before = page.url();
    await bar.getByRole('button').first().click();
    await expect(bar.getByText(/^(Pagado|Cubierto con un pago anterior|Pagado de más): /)).toBeVisible();
    expect(page.url()).toBe(before);
    await page.getByTestId('week-view').getByRole('link', { name: 'Lista' }).click();
    await expect(page).not.toHaveURL(/vista=/);
    await expect(page.getByTestId('week-cards')).toHaveCount(0);
  });

  test('archives an account and brings it back', async ({ page }) => {
    const name = await throwawayAccount();
    await page.goto('/finanzas/cuentas');
    const row = page.locator('li, div', { hasText: name }).filter({ has: page.getByRole('button', { name: 'Archivar' }) }).last();
    await row.getByRole('button', { name: 'Archivar' }).click();
    await page.getByRole('button', { name: 'Sí' }).click();

    const archived = page.locator('section', { has: page.getByRole('heading', { name: 'Archivadas' }) });
    await expect(archived.getByText(name)).toBeVisible();
    await archived.locator('div', { hasText: name }).last().getByRole('button', { name: 'Recuperar' }).click();
    await expect(archived.getByText(name)).toHaveCount(0);
    await expect(page.getByText(name)).toBeVisible();
  });
});
