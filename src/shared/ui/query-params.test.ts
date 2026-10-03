import { describe, expect, it } from 'vitest';
import { withParams } from './query-params';

describe('withParams', () => {
  const current = { estado: 'PENDING', mes: '2026-09', pagina: '3' };

  it('changes one filter and keeps the others', () => {
    expect(withParams('/semanas', current, { mes: '2026-08' })).toBe('/semanas?estado=PENDING&mes=2026-08&pagina=3');
  });

  it('removes a filter with null, without resurrecting the old value', () => {
    expect(withParams('/semanas', current, { mes: null })).toBe('/semanas?estado=PENDING&pagina=3');
    expect(withParams('/semanas', { mes: '2026-09' }, { mes: undefined })).toBe('/semanas');
  });

  it('drops the cursor when a filter changes, so page 3 of the old filter is not shown', () => {
    expect(withParams('/pagos', { filtro: 'todos', cursor: 'x|y' }, { filtro: 'anulados' }, { drop: ['cursor'] })).toBe(
      '/pagos?filtro=anulados',
    );
  });

  it('takes the first value of a repeated parameter and ignores blanks', () => {
    expect(withParams('/x', { a: ['1', '2'], b: '' }, {})).toBe('/x?a=1');
  });
});
