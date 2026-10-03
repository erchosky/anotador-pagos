import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

/**
 * Every badge and caption colour pair, in both themes, at WCAG AA (4.5:1 for
 * normal text), read straight from `globals.css` so a token cannot drift
 * below it unnoticed. Before 2026-09-26 «Parcial» was 3.8:1 in the light
 * theme and the grey of «futura»/«anulada» 4.1–4.3:1 in both.
 */

const css = readFileSync(join(process.cwd(), 'src/app/globals.css'), 'utf8');

function tokens(selector: ':root' | '.dark'): Record<string, [number, number, number]> {
  const start = css.indexOf(`${selector} {`);
  const block = css.slice(start, css.indexOf('\n}', start));
  const out: Record<string, [number, number, number]> = {};
  for (const match of block.matchAll(/--([a-z-]+):\s*oklch\(([\d.]+)%\s+([\d.]+)\s+([\d.]+)\)/g)) {
    out[match[1]!] = [Number(match[2]) / 100, Number(match[3]), Number(match[4])];
  }
  return out;
}

/** OKLCH → linear sRGB (clipped) → relative luminance. */
function luminance([L, C, h]: [number, number, number]): number {
  const a = C * Math.cos((h * Math.PI) / 180);
  const b = C * Math.sin((h * Math.PI) / 180);
  const l = (L + 0.3963377774 * a + 0.2158037573 * b) ** 3;
  const m = (L - 0.1055613458 * a - 0.0638541728 * b) ** 3;
  const s = (L - 0.0894841775 * a - 1.291485548 * b) ** 3;
  const clip = (v: number) => Math.min(1, Math.max(0, v));
  const r = clip(4.0767416621 * l - 3.3077115913 * m + 0.2309699292 * s);
  const g = clip(-1.2684380046 * l + 2.6097574011 * m - 0.3413193965 * s);
  const bl = clip(-0.0041960863 * l - 0.7034186147 * m + 1.707614701 * s);
  return 0.2126 * r + 0.7152 * g + 0.0722 * bl;
}

function contrast(fg: [number, number, number], bg: [number, number, number]): number {
  const [x, y] = [luminance(fg), luminance(bg)];
  return (Math.max(x, y) + 0.05) / (Math.min(x, y) + 0.05);
}

/** Text token on background token: every badge tone, and the captions on every surface. */
const PAIRS: Array<[string, string]> = [
  ['warning', 'warning-soft'], // Parcial
  ['danger', 'danger-soft'], // Vencida
  ['positive', 'positive-soft'], // Pagada
  ['info', 'info-soft'], // De más
  ['accent', 'accent-soft'], // En curso
  ['muted', 'surface-muted'], // Días cancelados
  ['faint', 'surface-muted'], // Futura, Anulada
  ['faint', 'surface'],
  ['faint', 'bg'],
  ['warning', 'surface'], // «Pendiente» amounts
  ['danger', 'surface'],
];

describe('theme contrast (WCAG AA)', () => {
  for (const theme of [':root', '.dark'] as const) {
    const t = tokens(theme);
    for (const [fg, bg] of PAIRS) {
      it(`${theme === ':root' ? 'light' : 'dark'}: --${fg} on --${bg}`, () => {
        expect(t[fg], `--${fg}`).toBeDefined();
        expect(t[bg], `--${bg}`).toBeDefined();
        expect(contrast(t[fg]!, t[bg]!)).toBeGreaterThanOrEqual(4.5);
      });
    }
  }

  it('reads what the stylesheet says (a known pair, computed by hand)', () => {
    // Black on white is 21:1 by definition; the conversion must agree.
    expect(contrast([0, 0, 0], [1, 0, 0])).toBeCloseTo(21, 0);
  });
});
