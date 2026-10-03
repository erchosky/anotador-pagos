import { expect, test, type Page } from '@playwright/test';
import { CLIENT_STATE, OWNER_STATE, expectNoHorizontalOverflow } from './helpers';

/**
 * The coverage calendar (fix pack §7): one grid per month on a desktop, the
 * month's weeks as rows on a phone, every day and row carrying its week's
 * state as text, paid-through and next-pending from the same SQL the
 * dashboards use, and a week that opens its panel.
 */
const isPhone = (page: Page) => (page.viewportSize()?.width ?? 1440) < 768;

/** The month's installments, whichever layout is on screen. */
async function expectMonthVisible(page: Page): Promise<void> {
  await expect(page.getByRole('list', { name: /^Cuotas de/ })).toBeVisible();
  if (!isPhone(page)) await expect(page.getByRole('grid').first()).toBeVisible();
}

/** Opens the panel of an installment: a day cell on a desktop, the installment's row on a phone. */
async function openWeek(page: Page, dayLabel: RegExp, weekLabel: string | RegExp): Promise<void> {
  if (isPhone(page)) {
    await page.getByRole('list', { name: /^Cuotas de/ }).getByRole('button', { name: weekLabel }).first().click();
  } else {
    await page.getByRole('gridcell', { name: dayLabel }).first().click();
  }
  await expect(page.getByTestId('period-panel')).toBeVisible();
}

test.describe('coverage calendar · OWNER', () => {
  test.use({ storageState: OWNER_STATE });

  test('shows the month, the legend and the two dates that matter', async ({ page }) => {
    await page.goto('/calendario');
    await expect(page.getByRole('heading', { name: 'Calendario' })).toBeVisible();
    await expectMonthVisible(page);
    await expect(page.getByLabel('Leyenda')).toBeVisible();
    await expect(page.getByTestId('paid-through')).toBeVisible();
    await expect(page.getByTestId('next-pending')).toBeVisible();
    await expectNoHorizontalOverflow(page);
  });

  test('a week opens its panel, with what it owes and a way to record a payment for it', async ({ page }) => {
    // The current month: its weeks are the last to be paid by the other specs,
    // which allocate oldest-first, so one of them still owes something.
    await page.goto('/calendario');
    const unpaid = /Pendiente|Parcial|Vencida/;
    await openWeek(page, unpaid, unpaid);

    const panel = page.getByTestId('period-panel');
    await expect(panel.getByText('Cuota', { exact: true })).toBeVisible();
    const record = panel.getByRole('link', { name: 'Registrar pago' });
    await expect(record).toHaveAttribute('href', /\/pagos\/nuevo\?semana=[0-9a-f-]{36}/);

    // The preselected week arrives in the form.
    await record.click();
    await page.waitForLoadState('networkidle');
    await expect(page.getByText('Este pago cubrirá')).toBeVisible();
  });

  test('the fourth installment runs to the last day of the month and never crosses into the next one (0054)', async ({ page }) => {
    // 22–30 June 2026 ends with June; 1 July opens July's first installment.
    await page.goto('/calendario?mes=2026-06');
    await expect(page.getByRole('list', { name: /^Cuotas de/ }).getByRole('button')).toHaveCount(4);
    await openWeek(page, /^30 de junio de 2026/, '22 – 30 jun');
    await expect(page.getByTestId('period-panel').getByText('22 – 30 jun')).toBeVisible();

    // July: the seeded holiday pause (13–26 July) removes the three installments it touches; 1–7 stands.
    await page.goto('/calendario?mes=2026-07');
    await openWeek(page, /^1 de julio de 2026/, '1 – 7 jul');
    await expect(page.getByTestId('period-panel').getByText('1 – 7 jul')).toBeVisible();
    await expect(page.getByRole('list', { name: /^Cuotas de/ }).getByRole('button')).toHaveCount(1);
  });
});

test.describe('coverage calendar · CLIENT', () => {
  test.use({ storageState: CLIENT_STATE });

  test('is reachable from the navigation and says the same as the OWNER side, in plain words', async ({ page }) => {
    await page.goto('/cliente');
    await page.getByRole('link', { name: 'Calendario' }).first().click();
    await expect(page).toHaveURL(/\/cliente\/calendario$/);
    await expectMonthVisible(page);
    await expect(page.getByTestId('paid-through')).toBeVisible();
    // No OWNER-only controls leak into the CLIENT's version.
    await expect(page.getByRole('link', { name: 'Registrar pago' })).toHaveCount(0);
    await expectNoHorizontalOverflow(page);
  });
});
