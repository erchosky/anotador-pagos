import type { ReportBlock } from './types';

/**
 * A plain comparison of two publications (§14.5): which blocks were added,
 * which removed, which changed, in reading order. Blocks are matched by a
 * stable signature (type + content + file), then the leftovers on both sides
 * are paired by type and position as "modified". Good enough to answer
 * "what changed between v2 and v3"; not a text diff engine.
 */
export type DiffEntry =
  | { kind: 'same'; block: ReportBlock }
  | { kind: 'added'; block: ReportBlock }
  | { kind: 'removed'; block: ReportBlock }
  | { kind: 'modified'; before: ReportBlock; after: ReportBlock };

export function signature(block: ReportBlock): string {
  return JSON.stringify([block.type, block.content ?? {}, block.attachment_id ?? null]);
}

export function diffBlocks(before: ReportBlock[], after: ReportBlock[]): DiffEntry[] {
  const remainingBefore = [...before];
  const entries: DiffEntry[] = [];
  const unmatchedAfter: ReportBlock[] = [];

  for (const block of after) {
    const index = remainingBefore.findIndex((candidate) => signature(candidate) === signature(block));
    if (index >= 0) {
      entries.push({ kind: 'same', block });
      remainingBefore.splice(index, 1);
    } else {
      unmatchedAfter.push(block);
      entries.push({ kind: 'added', block });
    }
  }

  // Pair leftovers of the same type as modifications, in order.
  for (const block of unmatchedAfter) {
    const index = remainingBefore.findIndex((candidate) => candidate.type === block.type);
    if (index < 0) continue;
    const previous = remainingBefore.splice(index, 1)[0]!;
    const position = entries.findIndex((entry) => entry.kind === 'added' && entry.block === block);
    entries[position] = { kind: 'modified', before: previous, after: block };
  }

  for (const block of remainingBefore) entries.push({ kind: 'removed', block });
  return entries;
}

export function summarizeDiff(entries: DiffEntry[]): { added: number; removed: number; modified: number } {
  return {
    added: entries.filter((e) => e.kind === 'added').length,
    removed: entries.filter((e) => e.kind === 'removed').length,
    modified: entries.filter((e) => e.kind === 'modified').length,
  };
}

/** The text a block carries, for display in a diff. */
export function blockText(block: ReportBlock): string {
  const content = block.content ?? {};
  if (content.items) return content.items.join('\n');
  if (content.text) return content.text;
  if (content.url) return content.label ? `${content.label} (${content.url})` : content.url;
  if (content.caption) return content.caption;
  return block.type === 'SEPARATOR' ? '—' : block.attachment_id ? 'Archivo' : '';
}
