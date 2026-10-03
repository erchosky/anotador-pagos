import { isAbsolute, normalize, resolve, sep } from 'node:path';

/**
 * Resolves `path` strictly inside `root`, or returns null.
 *
 * `target.startsWith(root)` is not containment: `/data/uploads_leak/x` starts
 * with `/data/uploads`. The rule is `target === root` or `target` starts with
 * `root + sep`. Before resolving, the path is rejected when it is absolute,
 * carries a NUL byte, a backslash, a percent-encoded sequence (the route gets
 * decoded segments, so an encoded `..` arriving here means somebody encoded it
 * twice), or any `..` segment at all — a storage path we issued never needs to
 * go up.
 */
export function resolveInside(root: string, path: string): string | null {
  if (typeof path !== 'string' || path.length === 0 || path.length > 1024) return null;
  if (path.includes('\0') || path.includes('\\') || /%[0-9a-f]{2}/i.test(path)) return null;
  if (isAbsolute(path)) return null;
  if (path.split('/').some((segment) => segment === '..' || segment === '.')) return null;

  const base = resolve(root);
  const target = resolve(base, normalize(path));
  if (target === base) return null; // a file, never the root itself
  return target.startsWith(base + sep) ? target : null;
}
