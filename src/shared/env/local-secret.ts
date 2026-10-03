/**
 * The HMAC secret behind the development providers: the local session cookie
 * (auth/local-provider.ts) and the signed file URLs (storage/filesystem-storage.ts).
 *
 * Both used to carry their own copy of the fallback. One value, one place, so
 * a cookie and a file URL are signed with the same key and the fallback can
 * be changed once. The fallback only ever applies outside production: both
 * modules refuse to load there, and the environment schema refuses the
 * providers that would need them.
 */
export function localDevelopmentSecret(): string {
  return process.env.LOCAL_AUTH_SECRET || 'local-development-only-secret';
}
