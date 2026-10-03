export interface RateLimitRule {
  /** Stable identifier, e.g. `login:email@example.com`. */
  key: string;
  limit: number;
  windowSeconds: number;
}

/**
 * The caller's address, as the platform reports it.
 *
 * On Vercel the function sits behind a proxy and `x-forwarded-for` carries the
 * chain; the first entry is the client. Locally there is no proxy and the
 * header is absent, so everything counts as one address — which is also what
 * happens if somebody forges the header behind a proxy that does not overwrite
 * it: the worst case degrades to the per-identity limit, never below it.
 */
export function clientAddress(headers: Headers): string {
  const forwarded = headers.get('x-forwarded-for');
  const first = forwarded?.split(',')[0]?.trim();
  const address = first || headers.get('x-real-ip')?.trim() || 'unknown';
  return address.slice(0, 64);
}

/**
 * Login is limited on three axes so that nobody can lock a known user out by
 * guessing at their name from elsewhere (mission §23):
 *
 *   - identity + address: 5 per quarter hour — the brute-force brake;
 *   - address alone: 30 per quarter hour — one machine cycling usernames;
 *   - identity alone: 60 per hour — a distributed attempt on one account
 *     still stops, at a level a person never reaches by mistyping.
 */
export function loginRules(identifier: string, address: string): RateLimitRule[] {
  const identity = identifier.toLowerCase();
  return [
    { key: `login:${identity}:${address}`, limit: 5, windowSeconds: 15 * 60 },
    { key: `login-ip:${address}`, limit: 30, windowSeconds: 15 * 60 },
    { key: `login-id:${identity}`, limit: 60, windowSeconds: 60 * 60 },
  ];
}

