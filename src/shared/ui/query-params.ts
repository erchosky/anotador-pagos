/**
 * Builds a URL that keeps the current filters and changes only the ones
 * named. A key set to `null` or `undefined` is removed; everything else is
 * kept as it was. Filters live in the URL so a view can be shared and
 * restored, and changing one must never quietly drop another (§18, §19).
 */
export function withParams(
  pathname: string,
  current: Record<string, string | string[] | undefined>,
  patch: Record<string, string | null | undefined>,
  options: { drop?: string[] } = {},
): string {
  const params = new URLSearchParams();
  for (const [key, value] of Object.entries(current)) {
    if (options.drop?.includes(key)) continue;
    const first = Array.isArray(value) ? value[0] : value;
    if (first) params.set(key, first);
  }
  for (const [key, value] of Object.entries(patch)) {
    if (value === null || value === undefined || value === '') params.delete(key);
    else params.set(key, value);
  }
  const query = params.toString();
  return query ? `${pathname}?${query}` : pathname;
}
