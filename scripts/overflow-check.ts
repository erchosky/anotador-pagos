/**
 * The mobile-first rule, checked: no screen may scroll sideways at any width
 * the application supports (§24). Every page is loaded at each width and the
 * document's scroll width compared with its client width; when one overflows,
 * the deepest element that sticks out is named, which is almost always the
 * cause.
 *
 *   pnpm tsx scripts/overflow-check.ts
 *
 * Needs the dev server (`pnpm dev --port 3111`) and the seeded database.
 * `OWNER_PAYMENT` and `CLIENT_PENDING_PAYMENT` name the rows the detail and
 * confirmation screens are opened with.
 */
import { chromium } from '@playwright/test';

const BASE = 'http://localhost:3111';
const PASSWORD = 'desarrollo-local-2026';
const WIDTHS = [320, 375, 390, 430, 768, 1280];

const OWNER = ['/panel', '/calendario', '/semanas', '/pagos', '/pagos/nuevo', `/pagos/${process.env.OWNER_PAYMENT}`, '/finanzas/extras', '/informes'];
const CLIENT = ['/cliente', '/cliente/semanas', '/cliente/pagos', '/cliente/calendario', `/cliente/pagos/${process.env.CLIENT_PENDING_PAYMENT}/confirmar`, `/cliente/pagos/${process.env.CLIENT_PENDING_PAYMENT}/recibo`];

async function signIn(page: import('@playwright/test').Page, user: string) {
  await page.goto(`${BASE}/entrar`);
  await page.getByLabel('Usuario').fill(user);
  await page.getByLabel('Contraseña').fill(PASSWORD);
  await page.getByRole('button', { name: 'Entrar' }).click();
  try {
    await page.waitForURL((url) => !url.pathname.startsWith('/entrar'), { timeout: 20_000 });
  } catch (error) {
    // The login screen is rate limited; say so instead of timing out blankly.
    console.error('no se pudo entrar como', user, '—', await page.locator('body').innerText());
    throw error;
  }
}

const problems: string[] = [];

async function sweep(user: string, paths: string[]) {
  const browser = await chromium.launch();
  const context = await browser.newContext({ viewport: { width: 1280, height: 900 } });
  const page = await context.newPage();
  await signIn(page, user);
  for (const path of paths) {
    for (const width of WIDTHS) {
      await page.setViewportSize({ width, height: 900 });
      await page.goto(`${BASE}${path}`, { waitUntil: 'networkidle' });
      const overflow = await page.evaluate(() => {
        const doc = document.documentElement;
        const offenders: string[] = [];
        if (doc.scrollWidth > doc.clientWidth + 1) {
          for (const el of Array.from(document.querySelectorAll<HTMLElement>('body *'))) {
            const box = el.getBoundingClientRect();
            if (box.width === 0) continue;
            // The source of an overflow is the deepest element that is wider
            // than the viewport and has no child as wide as itself.
            if (box.right > doc.clientWidth + 1) {
              const deepest = Array.from(el.children).every((c) => c.getBoundingClientRect().right <= box.right - 1);
              if (deepest) {
                offenders.push(`${el.tagName.toLowerCase()}[right ${Math.round(box.right)}] ${(el.className || '').toString().slice(0, 70)} :: ${el.textContent?.trim().slice(0, 30)}`);
                if (offenders.length > 5) break;
              }
            }
          }
          return { scrollWidth: doc.scrollWidth, clientWidth: doc.clientWidth, offenders };
        }
        return null;
      });
      if (overflow) problems.push(`${path} @${width}: ${overflow.scrollWidth}>${overflow.clientWidth} — ${overflow.offenders.join(' | ')}`);
    }
  }
  await browser.close();
}

async function main() {
  await sweep('owner', OWNER);
  await sweep('cliente', CLIENT);
  console.log(problems.length === 0 ? '✓ no horizontal overflow anywhere' : problems.join('\n'));
}

void main();
