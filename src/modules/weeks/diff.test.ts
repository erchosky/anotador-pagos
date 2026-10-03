import { describe, expect, it } from 'vitest';
import { blockText, diffBlocks, summarizeDiff } from './diff';
import type { ReportBlock } from './types';

const block = (id: string, type: ReportBlock['type'], text: string): ReportBlock => ({
  id,
  type,
  content: { text },
  attachment_id: null,
});

describe('diffBlocks', () => {
  it('reports added, removed and modified blocks, keeping unchanged ones in place', () => {
    const before = [block('a', 'HEADING', 'Qué hice'), block('b', 'PARAGRAPH', 'Fotos'), block('c', 'PARAGRAPH', 'Fichas')];
    const after = [block('x', 'HEADING', 'Qué hice'), block('y', 'PARAGRAPH', 'Fotos y vídeos'), block('z', 'CALLOUT', 'Ojo')];
    const entries = diffBlocks(before, after);
    expect(entries.map((e) => e.kind)).toEqual(['same', 'modified', 'added', 'removed']);
    expect(summarizeDiff(entries)).toEqual({ added: 1, removed: 1, modified: 1 });
    const modified = entries[1]!;
    expect(modified.kind).toBe('modified');
    if (modified.kind === 'modified') expect(modified.before.content.text).toBe('Fotos');
  });

  it('treats identical publications as unchanged', () => {
    const a = [block('a', 'PARAGRAPH', 'x')];
    expect(summarizeDiff(diffBlocks(a, [block('b', 'PARAGRAPH', 'x')]))).toEqual({ added: 0, removed: 0, modified: 0 });
  });

  it('describes every block type as text', () => {
    expect(blockText({ id: '1', type: 'BULLET_LIST', content: { items: ['a', 'b'] }, attachment_id: null })).toBe('a\nb');
    expect(blockText({ id: '2', type: 'LINK', content: { url: 'https://x', label: 'X' }, attachment_id: null })).toBe('X (https://x)');
    expect(blockText({ id: '3', type: 'SEPARATOR', content: {}, attachment_id: null })).toBe('—');
    expect(blockText({ id: '4', type: 'IMAGE', content: {}, attachment_id: 'f' })).toBe('Archivo');
  });
});
