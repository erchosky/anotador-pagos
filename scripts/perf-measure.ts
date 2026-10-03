/**
 * Measures what a person feels: the time to the first byte of each page and
 * the time until the document is complete, as both roles, against a running
 * production build. It also counts the SQL statements PostgreSQL logged while
 * each page rendered, which is the number that explains the other two.
 *
 *   pnpm build && pnpm start --port 3200 &
 *   PERF_BASE_URL=http://localhost:3200 pnpm tsx scripts/perf-measure.ts
 *
 * Statement counting needs `alter database <db> set log_statement = 'all'` on
 * the local PostgreSQL and `PERF_PG_LOG` pointing at its log file. Without it
 * the query columns stay empty; nothing is invented.
 *
 * Runs each route `PERF_RUNS` times (default 5) after one warm-up and reports
 * the median, so a single slow compile or GC pause does not become "the number".
 */

import { statSync, openSync, readSync, closeSync } from 'node:fs';
import { chromium, type BrowserContext, type Page } from '@playwright/test';
import { config } from 'dotenv';

config({ path: '.env.local', quiet: true });

const BASE_URL = process.env.PERF_BASE_URL ?? 'http://localhost:3200';
const RUNS = Number(process.env.PERF_RUNS ?? 5);
const PG_LOG = process.env.PERF_PG_LOG ?? '/opt/homebrew/var/log/postgresql@16.log';

const CREDENTIALS = {
  owner: { username: 'owner', password: 'desarrollo-local-2026', home: '/panel' },
  client: { username: 'cliente', password: 'desarrollo-local-2026', home: '/cliente' },
} as const;

interface Sample {
  ttfbMs: number;
  totalMs: number;
  statements: number | null;
  requests: number;
}

function median(values: number[]): number {
  const sorted = [...values].sort((a, b) => a - b);
  const middle = Math.floor(sorted.length / 2);
  return sorted.length % 2 ? sorted[middle]! : Math.round((sorted[middle - 1]! + sorted[middle]!) / 2);
}

function logSize(): number | null {
  try {
    return statSync(PG_LOG).size;
  } catch {
    return null;
  }
}

/** Statements logged between two offsets of the PostgreSQL log. */
function countStatements(from: number | null, to: number | null): number | null {
  if (from === null || to === null || to <= from) return from === null || to === null ? null : 0;
  const fd = openSync(PG_LOG, 'r');
  try {
    const buffer = Buffer.alloc(to - from);
    readSync(fd, buffer, 0, to - from, from);
    const text = buffer.toString('utf8');
    // node-postgres uses the extended protocol: parameterised statements are
    // logged as "execute <unnamed>: …"; the transaction control ones as
    // "statement: begin" etc. Both are round trips.
    return (text.match(/LOG: {2}(?:execute [^:]+|statement):/g) ?? []).length;
  } finally {
    closeSync(fd);
  }
}

async function signIn(context: BrowserContext, who: (typeof CREDENTIALS)[keyof typeof CREDENTIALS]) {
  const page = await context.newPage();
  await page.goto(`${BASE_URL}/entrar`);
  await page.getByLabel('Usuario').fill(who.username);
  await page.getByLabel('Contraseña').fill(who.password);
  const before = logSize();
  const started = performance.now();
  await page.getByRole('button', { name: 'Entrar' }).click();
  await page.waitForURL(`**${who.home}`);
  await page.waitForLoadState('load');
  const loginMs = Math.round(performance.now() - started);
  const statements = countStatements(before, logSize());
  await page.close();
  return { loginMs, statements };
}

async function measure(page: Page, path: string): Promise<Sample> {
  let requests = 0;
  const onRequest = () => {
    requests += 1;
  };
  page.on('request', onRequest);
  const before = logSize();
  await page.goto(`${BASE_URL}${path}`, { waitUntil: 'load' });
  const timing = await page.evaluate(() => {
    const nav = performance.getEntriesByType('navigation')[0] as PerformanceNavigationTiming | undefined;
    return nav
      ? { ttfb: nav.responseStart - nav.requestStart, total: nav.loadEventEnd - nav.startTime }
      : { ttfb: 0, total: 0 };
  });
  // Give any streamed Suspense boundary its chance to land before counting.
  await page.waitForLoadState('networkidle').catch(() => undefined);
  const statements = countStatements(before, logSize());
  page.off('request', onRequest);
  return { ttfbMs: Math.round(timing.ttfb), totalMs: Math.round(timing.total), statements, requests };
}

async function firstHref(page: Page, listPath: string, pattern: RegExp): Promise<string | null> {
  await page.goto(`${BASE_URL}${listPath}`, { waitUntil: 'load' });
  const hrefs = await page.locator('a[href]').evaluateAll((anchors) =>
    anchors.map((a) => (a as HTMLAnchorElement).getAttribute('href') ?? ''),
  );
  return hrefs.find((href) => pattern.test(href)) ?? null;
}

async function main() {
  const browser = await chromium.launch();
  const rows: string[] = [];
  rows.push('| Rol | Ruta | TTFB (ms) | Total (ms) | Consultas SQL | Peticiones |');
  rows.push('|---|---|---|---|---|---|');

  for (const [role, who] of Object.entries(CREDENTIALS)) {
    const context = await browser.newContext({ baseURL: BASE_URL, locale: 'es-ES', timezoneId: 'Europe/Madrid' });
    const login = await signIn(context, who);
    rows.push(`| ${role} | login → ${who.home} | — | ${login.loginMs} | ${login.statements ?? '—'} | — |`);

    const page = await context.newPage();
    const routes: string[] = [];
    if (role === 'owner') {
      routes.push('/panel', '/calendario', '/semanas', '/pagos', '/finanzas', '/finanzas/gastos', '/mas', '/informes', '/actividad');
      const week = await firstHref(page, '/semanas', /^\/semanas\/[0-9a-f-]{36}$/);
      if (week) routes.push(week);
      const payment = await firstHref(page, '/pagos', /^\/pagos\/[0-9a-f-]{36}$/);
      if (payment) routes.push(payment);
    } else {
      routes.push('/cliente', '/cliente/calendario', '/cliente/semanas', '/cliente/pagos', '/cliente/avisos');
      const week = await firstHref(page, '/cliente/semanas', /^\/cliente\/semanas\/[0-9a-f-]{36}$/);
      if (week) routes.push(week);
      const payment = await firstHref(page, '/cliente/pagos', /^\/cliente\/pagos\/[0-9a-f-]{36}$/);
      if (payment) routes.push(payment);
    }

    for (const route of routes) {
      await measure(page, route); // warm-up
      const samples: Sample[] = [];
      for (let i = 0; i < RUNS; i += 1) samples.push(await measure(page, route));
      const label = route.replace(/[0-9a-f-]{36}/, '[id]');
      const statements = samples.every((s) => s.statements !== null)
        ? median(samples.map((s) => s.statements as number))
        : '—';
      rows.push(
        `| ${role} | ${label} | ${median(samples.map((s) => s.ttfbMs))} | ${median(samples.map((s) => s.totalMs))} | ${statements} | ${median(samples.map((s) => s.requests))} |`,
      );
    }
    await context.close();
  }

  await browser.close();
  process.stdout.write(`${rows.join('\n')}\n`);
}

main().catch((error: unknown) => {
  process.stderr.write(`${(error as Error).stack ?? String(error)}\n`);
  process.exit(1);
});
