/**
 * The handle people sign in with.
 *
 * Mirrors the database check on `profiles.username`
 * (`^[a-z0-9_.-]{3,32}$`, citext). Kept free of server imports so the form and
 * the action share one definition and the unit tests need no database.
 */
// The hyphen is escaped: browsers compile `pattern=` with the `v` flag, where
// an unescaped `-` at the end of a class is a syntax error and the whole
// check is silently dropped.
export const USERNAME_PATTERN = /^[a-z0-9_.\-]{3,32}$/;

export const USERNAME_HINT = 'De 3 a 32 caracteres: letras minúsculas, números, punto, guion o guion bajo.';

/** Lower-cases and trims; returns null when the result is not a valid handle. */
export function normalizeUsername(raw: unknown): string | null {
  if (typeof raw !== 'string') return null;
  const value = raw.trim().toLowerCase();
  return USERNAME_PATTERN.test(value) ? value : null;
}
