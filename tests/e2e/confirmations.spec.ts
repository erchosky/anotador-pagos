import { expect, test, type Page } from '@playwright/test';
import { CLIENT, OWNER_STATE, expectNoHorizontalOverflow, openForm, submitPayment } from './helpers';

/** Draws a short squiggle across the pad, the way a finger would (§43). */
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
 * The whole confirmation round trip (§48): the OWNER asks, the CLIENT signs,
 * the OWNER sees it. Both halves run in the same browser but in separate
 * contexts, because the point of the feature is that identity comes from the
 * session and not from the link.
 */
test('un pago se confirma de extremo a extremo', async ({ browser }, testInfo) => {
  test.slow();

  const ownerContext = await browser.newContext({ ...testInfo.project.use, storageState: OWNER_STATE });
  const owner = await ownerContext.newPage();

  // A payment of its own, so a rerun never collides with an open request.
  await openForm(owner, '/pagos/nuevo');
  await owner.getByLabel('Importe').fill('75');
  await submitPayment(owner);
  await owner.waitForURL(/\/pagos\/[0-9a-f-]{36}$/);
  const paymentUrl = owner.url();

  await expect(owner.getByText('Sin confirmar')).toBeVisible();
  await owner.getByRole('button', { name: 'Solicitar confirmación' }).click();

  // The link is shown exactly once, because only its hash is stored (§8).
  const linkField = owner.getByLabel('Enlace de confirmación');
  await expect(linkField).toBeVisible();
  const link = await linkField.inputValue();
  expect(link).toContain('/cliente/confirmar/');

  await owner.reload();
  await expect(owner.getByText('Pendiente de confirmar')).toBeVisible();
  await expect(linkField).toHaveCount(0);

  // ---- the CLIENT's side, starting logged out ----------------------------
  // The realistic case: the link arrives on a phone with no session. It has to
  // survive the login and come back to the same page.
  const clientContext = await browser.newContext({
    ...testInfo.project.use,
    storageState: { cookies: [], origins: [] },
  });
  const client = await clientContext.newPage();
  await client.goto(link);

  await expect(client).toHaveURL(/\/entrar\?next=/);
  await client.getByLabel('Usuario').fill(CLIENT.username);
  await client.getByLabel('Contraseña').fill(CLIENT.password);
  await client.getByRole('button', { name: 'Entrar' }).click();
  await expect(client).toHaveURL(link);

  await expect(client.getByRole('heading', { name: 'Confirmación de pago' })).toBeVisible();
  await expect(client.getByText('75,00 €').first()).toBeVisible();
  await expectNoHorizontalOverflow(client);

  const confirm = client.getByRole('button', { name: /^Firmar y confirmar/ });
  await expect(confirm).toBeDisabled();

  await sign(client);
  await expect(client.getByText('Firma lista.')).toBeVisible();

  // The phone is turned sideways (the box changes size): the signature stays.
  const upright = client.viewportSize();
  if (upright) {
    await client.setViewportSize({ width: upright.height, height: upright.width });
    await expect(client.getByText('Firma lista.')).toBeVisible();
    const inkAfterRotation = await client.getByLabel('Área de firma').evaluate((canvas: HTMLCanvasElement) => {
      const ctx = canvas.getContext('2d')!;
      const { data } = ctx.getImageData(0, 0, canvas.width, canvas.height);
      let ink = 0;
      for (let i = 3; i < data.length; i += 4) if (data[i]! > 0) ink += 1;
      return { ink, width: canvas.width };
    });
    expect(inkAfterRotation.ink, 'la firma sigue dibujada tras girar').toBeGreaterThan(50);
    await client.setViewportSize(upright);
    await expect(client.getByText('Firma lista.')).toBeVisible();
  }

  await expect(confirm).toBeDisabled(); // signed, but the statement is not accepted yet
  await client.getByRole('checkbox').check();
  await expect(confirm).toBeEnabled();

  // The voluntary extra (0054): nothing preselected, the button says the total, the statement grows a clause.
  await expect(client.getByTestId('extra-none')).toHaveAttribute('aria-checked', 'true');
  await expect(confirm).toHaveText(/Firmar y confirmar · 75,00\s€/);
  await client.getByTestId('extra-1000').click();
  await expect(client.getByTestId('confirmation-total')).toContainText('85,00 €');
  await expect(confirm).toHaveText(/Firmar y confirmar · 85,00\s€/);
  await expect(client.getByTestId('statement')).toContainText('extra de 10,00 €');

  await confirm.click();
  await expect(client.getByText('Pago confirmado')).toBeVisible();
  // What was signed: base, extra and total, apart.
  await expect(client.getByTestId('summary-extra')).toContainText('10,00 €');
  await expect(client.getByTestId('summary-extra')).toContainText('85,00 €');

  // Reopening the same link shows the outcome, never the form again (§27).
  await client.goto(link);
  await expect(client.getByText('Pago confirmado')).toBeVisible();
  await expect(client.getByLabel('Área de firma')).toHaveCount(0);

  // ---- back to the OWNER -------------------------------------------------
  await owner.goto(paymentUrl);
  await expect(owner.locator("header").getByText("Confirmado por el cliente")).toBeVisible();
  await expect(owner.getByTestId("payment-timeline").getByText("Confirmado por el cliente")).toBeVisible();
  await owner.getByRole('link', { name: 'Ver' }).click();

  await expect(owner).toHaveURL(/\/confirmacion\/[0-9a-f-]{36}$/);
  // v2 (0030) names the amount, the method, the date and the weeks instead of
  // one sentence for every payment. The method is whichever the form defaulted
  // to — it remembers the last one used — so the assertion is on the shape of
  // the sentence and on the amount, which are what changed.
  await expect(owner.getByText(/Confirmo que he .*75,00\s€.*correspondiente a.*extra de 10,00\s€.*85,00\s€/)).toBeVisible();
  await expect(owner.getByRole('img', { name: /Firma/ })).toBeVisible();
  await expectNoHorizontalOverflow(owner);

  // The OWNER's payment: agreed 75, extra 10, total received 85 — the extra covers no installment.
  await owner.goto(paymentUrl);
  await expect(owner.getByTestId('payment-extra')).toContainText('10,00 €');
  await expect(owner.getByTestId('payment-total')).toContainText('85,00 €');
  await owner.goto('/finanzas/extras');
  await expect(owner.getByTestId('extras-list')).toContainText('Extra 10,00 €');
  await expect(owner.getByTestId('extras-count')).not.toHaveText('0');

  await clientContext.close();
  await ownerContext.close();
});
