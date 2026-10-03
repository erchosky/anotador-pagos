import { expect, test } from '@playwright/test';
import { OWNER_STATE, CLIENT_STATE } from './helpers';

/**
 * Final QA §14 · gallery: several images in one go, reordered, one removed,
 * published, and read by the CLIENT as a grid with a lightbox.
 */
// The CLIENT test reads the week the OWNER test published: same file, in order.
test.describe.configure({ mode: 'serial' });
let periodId = '';

test.describe('gallery', () => {
  test.use({ storageState: OWNER_STATE });

  test('uploads two images at once, reorders, removes one and publishes', async ({ page }) => {
    await page.goto('/semanas');
    const rowLink = page.locator('tr', { hasText: 'Sin informe' }).first().getByRole('link').first();
    const cardLink = page.getByRole('link', { name: /Sin informe/ }).first();
    await rowLink.or(cardLink).filter({ visible: true }).first().click();
    await page.waitForURL(/\/semanas\/[0-9a-f-]{36}$/);
    periodId = page.url().split('/').pop()!;
    await page.getByRole('link', { name: 'Escribir informe' }).first().click();
    await expect(page).toHaveURL(/\/editar$/);

    await page.getByLabel('Título de la cuota').fill('Semana con galería');
    await page.getByRole('button', { name: 'Añadir bloque' }).click();
    await page.getByRole('menuitem', { name: /^Galería/ }).click();

    await page.getByLabel('Añadir imágenes a la galería').setInputFiles(['tests/e2e/fixtures/uno.png', 'tests/e2e/fixtures/dos.png']);
    await expect(page.getByLabel('Pie de foto 2')).toBeVisible({ timeout: 20_000 });
    await page.getByLabel('Pie de foto 1').fill('Uno');
    await page.getByLabel('Pie de foto 2').fill('Dos');

    // Reorder: the second becomes first.
    await page.getByRole('button', { name: 'Mover antes' }).nth(1).click();
    await expect(page.getByLabel('Pie de foto 1')).toHaveValue('Dos');
    await expect(page.getByLabel('Pie de foto 2')).toHaveValue('Uno');

    // Add a third, then remove it.
    await page.getByLabel('Añadir imágenes a la galería').setInputFiles(['tests/e2e/fixtures/uno.png']);
    await expect(page.getByLabel('Pie de foto 3')).toBeVisible({ timeout: 20_000 });
    await page.getByRole('button', { name: 'Quitar imagen' }).nth(2).click();
    await expect(page.getByLabel('Pie de foto 3')).toHaveCount(0);

    await expect(page.getByTestId('save-status')).toContainText(/Guardado/, { timeout: 15_000 });
    await page.getByRole('button', { name: /Publicar/ }).first().click();
    await expect(page.getByRole('button', { name: 'Retirar publicación' })).toBeVisible();
  });
});

test.describe('gallery · CLIENT', () => {
  test.use({ storageState: CLIENT_STATE });

  test('reads the published gallery in order and opens the lightbox', async ({ page }) => {
    await page.goto(`/cliente/semanas/${periodId}`);
    await expect(page.getByText('Semana con galería')).toBeVisible();
    const thumbs = page.getByRole('button', { name: /^Ampliar/ });
    await expect(thumbs).toHaveCount(2);
    await expect(thumbs.nth(0)).toHaveAttribute('aria-label', 'Ampliar Dos');
    await expect(thumbs.nth(1)).toHaveAttribute('aria-label', 'Ampliar Uno');
    await thumbs.nth(0).click();
    await expect(page.getByRole('dialog')).toBeVisible();
    await page.getByRole('button', { name: 'Siguiente' }).click();
    await expect(page.getByRole('dialog')).toContainText('Uno');
    await page.getByRole('button', { name: 'Cerrar' }).click();
    await expect(page.getByRole('dialog')).toHaveCount(0);
  });
});
