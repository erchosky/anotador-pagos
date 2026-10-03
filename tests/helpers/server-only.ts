/**
 * Stand-in for the `server-only` package under Vitest. The real module throws
 * when imported outside a React Server Components bundle, which is exactly
 * where the integration suite lives; the guard it provides (no server module
 * in a client bundle) is enforced by `next build`, not here.
 */
export {};
