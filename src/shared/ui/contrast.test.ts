import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

/**
 * Text colours are held to WCAG AA (4.5:1) against the two surfaces they are
 * read on, in both themes. A caption is still text: `--faint` is the one that
 * drifts, so it is measured rather than eyeballed (§107).
 */
function oklchToRgb(l: number, c: number, hDeg: number): [number, number, number] {
  const h = (hDeg * Math.PI) / 180;
  const a = c * Math.cos(h);
  const b = c * Math.sin(h);
  const lCube = (l + 0.3963377774 * a + 0.2158037573 * b) ** 3;
  const mCube = (l - 0.1055613458 * a - 0.0638541728 * b) ** 3;
  const sCube = (l - 0.0894841775 * a - 1.291485548 * b) ** 3;
  const rgb: [number, number, number] = [
    4.0767416621 * lCube - 3.3077115913 * mCube + 0.2309699292 * sCube,
    -1.2684380046 * lCube + 2.6097574011 * mCube - 0.3413193965 * sCube,
    -0.0041960863 * lCube - 0.7034186147 * mCube + 1.707614701 * sCube,
  ];
  return rgb.map((value) => Math.min(1, Math.max(0, value))) as [number, number, number];
}

/** These are already linear-light values, which is what the formula wants. */
function luminance([r, g, b]: [number, number, number]): number {
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

function contrast(foreground: string, background: string): number {
  const [a, b] = [luminance(parse(foreground)), luminance(parse(background))].sort((x, y) => y - x) as [number, number];
  return (a + 0.05) / (b + 0.05);
}

function parse(value: string): [number, number, number] {
  const match = /oklch\(([\d.]+)%\s+([\d.]+)\s+([\d.]+)\)/.exec(value);
  if (!match) throw new Error(`not an oklch colour: ${value}`);
  return oklchToRgb(Number(match[1]) / 100, Number(match[2]), Number(match[3]));
}

/** The tokens of one theme block, by name. */
function tokens(css: string, selector: string): Record<string, string> {
  const start = css.indexOf(selector);
  const block = css.slice(start, css.indexOf('}', start));
  const found: Record<string, string> = {};
  for (const match of block.matchAll(/--([a-z-]+):\s*(oklch\([^)]+\))/g)) found[match[1]!] = match[2]!;
  return found;
}

describe('text colours', () => {
  const css = readFileSync(join(process.cwd(), 'src', 'app', 'globals.css'), 'utf8');
  const themes = {
    claro: tokens(css, ':root {'),
    oscuro: tokens(css, '.dark {'),
  };

  for (const [theme, palette] of Object.entries(themes)) {
    for (const name of ['text', 'muted', 'faint']) {
      for (const surface of ['surface', 'bg']) {
        it(`${theme}: --${name} reaches 4.5:1 on --${surface}`, () => {
          expect(palette[name]).toBeDefined();
          expect(palette[surface]).toBeDefined();
          expect(contrast(palette[name]!, palette[surface]!)).toBeGreaterThanOrEqual(4.5);
        });
      }
    }
  }
});
