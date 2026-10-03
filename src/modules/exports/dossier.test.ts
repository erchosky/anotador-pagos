import { describe, expect, it, vi } from 'vitest';

vi.mock('server-only', () => ({}));

import { MAX_EMBEDDED_SIGNATURES, planSignatureImages } from './dossier';

const png = (size = 1000) => ({ signature_size_bytes: size, signature_mime_type: 'image/png' });

describe('dossier: signature images are never dropped silently', () => {
  it('embeds up to the budget and names the reason for each one left out', () => {
    const plan = planSignatureImages(Array.from({ length: MAX_EMBEDDED_SIGNATURES + 3 }, () => png()));
    expect(plan.filter((p) => p.embed)).toHaveLength(MAX_EMBEDDED_SIGNATURES);
    expect(plan.slice(MAX_EMBEDDED_SIGNATURES).map((p) => p.reason)).toEqual(['over_budget', 'over_budget', 'over_budget']);
    // Every confirmation is still in the plan: the list is never shortened.
    expect(plan).toHaveLength(MAX_EMBEDDED_SIGNATURES + 3);
  });

  it('an oversized or non-PNG signature is listed with its reason and does not consume the budget', () => {
    const plan = planSignatureImages([png(600 * 1024), { signature_size_bytes: 10, signature_mime_type: 'image/jpeg' }, png()]);
    expect(plan.map((p) => [p.embed, p.reason])).toEqual([
      [false, 'unavailable'],
      [false, 'not_png'],
      [true, null],
    ]);
  });
});
