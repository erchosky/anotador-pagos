import { createServerClient } from '@supabase/ssr';
import { NextResponse, type NextRequest } from 'next/server';
import { configurationStatus } from '@/shared/env';

/**
 * Per-request CSP nonce (SECURITY.md §6).
 *
 * Next reads the nonce out of the request's CSP header and stamps it on the
 * scripts it injects; our one inline script reads it from `x-nonce` in the root
 * layout. That removes `'unsafe-inline'` from `script-src` in production, which
 * is the difference between a CSP that documents intent and one that actually
 * stops injected script from running.
 */
export async function proxy(request: NextRequest): Promise<NextResponse> {
  const nonce = Buffer.from(crypto.randomUUID()).toString('base64');
  const isProduction = process.env.NODE_ENV === 'production';

  const csp = [
    "default-src 'self'",
    // Next's bootstrap and our theme script carry the nonce. `strict-dynamic`
    // lets those trusted scripts load the chunks they need; dev additionally
    // needs eval for fast refresh.
    `script-src 'self' 'nonce-${nonce}' 'strict-dynamic'${isProduction ? '' : " 'unsafe-eval'"}`,
    // Styles stay permissive on purpose: Next injects inline style attributes,
    // and injected CSS cannot execute.
    "style-src 'self' 'unsafe-inline'",
    "img-src 'self' blob: data: https://*.supabase.co",
    "font-src 'self' data:",
    `connect-src 'self' https://*.supabase.co wss://*.supabase.co${isProduction ? '' : ' ws://localhost:*'}`,
    "media-src 'self' https://*.supabase.co",
    "object-src 'none'",
    "base-uri 'self'",
    "form-action 'self'",
    "frame-ancestors 'none'",
    ...(isProduction ? ['upgrade-insecure-requests'] : []),
  ].join('; ');

  const requestHeaders = new Headers(request.headers);
  requestHeaders.set('x-nonce', nonce);
  // Server components cannot read the current path, and the page guards need it
  // to send a visitor back where they were going after signing in.
  requestHeaders.set('x-pathname', `${request.nextUrl.pathname}${request.nextUrl.search}`);
  requestHeaders.set('content-security-policy', csp);

  // An installation with no credentials has nothing to serve. Say so on a page
  // that needs no database, instead of throwing from whichever route was asked
  // for first. `/configuracion` sends visitors back to `/entrar` once the
  // environment is complete, so this is not a trap.
  if (!configurationStatus().configured && request.nextUrl.pathname !== '/configuracion') {
    const setup = NextResponse.rewrite(new URL('/configuracion', request.url), {
      request: { headers: requestHeaders },
    });
    setup.headers.set('content-security-policy', csp);
    return setup;
  }

  let response = NextResponse.next({ request: { headers: requestHeaders } });
  response.headers.set('content-security-policy', csp);

  // Session refresh (Supabase SSR). The access token lives an hour; refreshing
  // it and storing the rotated pair can only happen where cookies can be
  // written, and a Server Component is not such a place. Doing it here, on
  // every request that carries a session cookie, is what keeps a person
  // signed in past that hour. Refresh tokens rotate, so the new pair must be
  // written both on the request the page will read and on the response the
  // browser keeps. Skipped for the development providers and for anonymous
  // requests, which have nothing to refresh.
  if (process.env.AUTH_PROVIDER !== 'local' && request.cookies.getAll().some((cookie) => cookie.name.startsWith('sb-'))) {
    const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
    const key = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY;
    if (url && key) {
      const supabase = createServerClient(url, key, {
        cookies: {
          getAll: () => request.cookies.getAll(),
          setAll: (items) => {
            for (const { name, value } of items) request.cookies.set(name, value);
            // The page reads the request headers copied above, taken before
            // the tokens rotated: without this it would get the expired access
            // token and refresh again with a refresh token already spent.
            requestHeaders.set('cookie', request.cookies.toString());
            response = NextResponse.next({ request: { headers: requestHeaders } });
            response.headers.set('content-security-policy', csp);
            for (const { name, value, options } of items) response.cookies.set(name, value, options);
          },
        },
      });
      // Verifies locally and refreshes only when the token has expired. An
      // invalid or revoked session is simply not refreshed; the page guards
      // send the visitor to `/entrar` as before.
      await supabase.auth.getClaims().catch(() => undefined);
    }
  }

  return response;
}

export const config = {
  matcher: [
    /*
     * Everything except static assets and the image optimiser: those are served
     * straight from disk and carry no script.
     */
    {
      source: '/((?!_next/static|_next/image|favicon.ico|icons/|manifest.webmanifest).*)',
      missing: [
        { type: 'header', key: 'next-router-prefetch' },
        { type: 'header', key: 'purpose', value: 'prefetch' },
      ],
    },
  ],
};
