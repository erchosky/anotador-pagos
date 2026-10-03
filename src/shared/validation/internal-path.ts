/**
 * Whether a string is a path inside this app, safe to redirect to.
 *
 * «Starts with `/` and not `//`» is not enough: a browser reads `\` as `/`,
 * so `/\evil.example` — or `/%5Cevil.example`, which Next decodes before it
 * answers — lands on another host, and it drops tabs and newlines, so
 * `/\t/evil.example` becomes `//evil.example`. The login's `next` was that
 * hole (audit 2026-09-26). One definition, for every place that follows a
 * path it did not write itself.
 */
export function isInternalPath(value: unknown, maxLength = 300): value is string {
  if (typeof value !== 'string' || value.length === 0 || value.length > maxLength) return false;
  if (!value.startsWith('/')) return false;

  let decoded: string;
  try {
    decoded = decodeURIComponent(value);
  } catch {
    return false;
  }

  for (const candidate of [value, decoded]) {
    // Backslashes and control characters (tab, newline…) have no business in
    // an app path and are exactly what browsers rewrite.
    if (/[\\\u0000-\u001f\u007f]/.test(candidate)) return false;
    if (candidate.startsWith('//')) return false;
  }
  return true;
}
