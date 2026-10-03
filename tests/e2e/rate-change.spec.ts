import { expect, test } from '@playwright/test';
import { OWNER_STATE } from './helpers';

test.use({ storageState: OWNER_STATE });

/**
 * Changing the monthly rate from Ajustes → Acuerdo (0054): the OWNER picks
 * the amount and the month it starts from (only months that have not
 * started are offered), reads the exact sentence of what will happen,
 * confirms, and the earlier months keep their price.
 */
test('the rate changes from a chosen future month, after an explicit confirmation', async ({ page }, testInfo) => {
  await page.goto('/ajustes/acuerdo');
  await expect(page.getByTestId('current-rate')).toContainText('300,00 €');

  await page.getByRole('button', { name: 'Cambiar tarifa' }).click();
  await page.getByLabel('Nueva tarifa mensual').fill('400');
  const select = page.getByTestId('rate-period');
  const options = await select.locator('option').allTextContents();
  expect(options.length).toBeGreaterThan(3);
  // Both projects share one seeded database: each picks its own future period so
  // the second run does not collide with the rate the first one saved.
  const index = testInfo.project.name === 'movil' ? 2 : 1;
  await select.selectOption({ index });
  const chosen = options[index]!;
  await expect(page.getByTestId('rate-simulation')).toContainText('De 300,00 € a 400,00 € al mes');
  await expect(page.getByTestId('rate-simulation')).toContainText('100,00 €'); // each of the four installments

  await page.getByRole('button', { name: 'Continuar' }).click();
  const confirmation = page.getByTestId('rate-confirmation');
  await expect(confirmation).toContainText('La tarifa mensual cambiará de 300,00 € a 400,00 € a partir de');
  await expect(confirmation).toContainText(chosen.toLowerCase());
  await expect(confirmation).toContainText('Los meses anteriores permanecerán sin cambios');

  await page.getByRole('button', { name: 'Confirmar cambio' }).click();
  await expect(page.getByText('Tarifa actualizada')).toBeVisible();
  // The current rate is still 300 € (the change is in the future); the history lists both.
  await expect(page.getByTestId('current-rate')).toContainText('300,00 €');
  await expect(page.getByText('400,00 € / mes', { exact: true }).first()).toBeVisible();
});
