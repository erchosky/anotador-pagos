import { z } from 'zod';

/**
 * An amount in minor units, from a form field.
 *
 * `Number('')` is `0`, so an empty field used to become 0 € and — in the
 * reconciliation form — "the real balance is 0 €". Blank, whitespace and
 * non-integer input are validation errors now, never a silent zero. Use
 * `zOptionalMoneyMinor` for a field that may legitimately be left out.
 */
export const zMoneyMinor = z.union([z.string(), z.number()]).transform((value, ctx) => {
  if (typeof value === 'number') {
    if (!Number.isFinite(value)) {
      ctx.addIssue({ code: 'custom', message: 'Importe no válido.' });
      return z.NEVER;
    }
    return Math.round(value);
  }
  const trimmed = value.trim();
  if (trimmed === '') {
    ctx.addIssue({ code: 'custom', message: 'Escribe un importe.' });
    return z.NEVER;
  }
  if (!/^-?\d+$/.test(trimmed)) {
    ctx.addIssue({ code: 'custom', message: 'Importe no válido.' });
    return z.NEVER;
  }
  return Number(trimmed);
});

/** The same, but a blank field means "not given" rather than an error. */
export const zOptionalMoneyMinor = z.preprocess(
  (value) => (value === null || (typeof value === 'string' && value.trim() === '') ? undefined : value),
  zMoneyMinor.optional(),
);
