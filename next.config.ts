import type { NextConfig } from 'next';

/**
 * The Content-Security-Policy is set per request in `src/proxy.ts`, because it
 * carries a nonce. Everything static lives here.
 */
const securityHeaders = [
  { key: 'X-Content-Type-Options', value: 'nosniff' },
  { key: 'X-Frame-Options', value: 'DENY' },
  { key: 'Referrer-Policy', value: 'same-origin' },
  { key: 'X-Robots-Tag', value: 'noindex, nofollow, noarchive' },
  { key: 'Permissions-Policy', value: 'camera=(), microphone=(), geolocation=(), interest-cohort=()' },
  { key: 'Strict-Transport-Security', value: 'max-age=63072000; includeSubDomains; preload' },
];

const nextConfig: NextConfig = {
  reactStrictMode: true,
  poweredByHeader: false,
  typedRoutes: true,
  // Loaded from node_modules at run time: bundling it would follow the optional S3 reader of its
  // unzip library, which needs a package this application does not use.
  serverExternalPackages: ['exceljs'],
  // The application never uses `next/image`: attachments are served through
  // signed URLs and rendered with plain <img>. Turning the optimiser off
  // closes the `/_next/image` endpoint, which is the only place `sharp` (and
  // its libheif advisories) would ever run.
  images: { unoptimized: true },
  experimental: {
    optimizePackageImports: ['lucide-react'],
    // Every page here is dynamic, and Next keeps a dynamic page in the
    // browser's router cache for 0 s by default: going Inicio → Pagos → Inicio
    // re-rendered Inicio on the server every time. Thirty seconds makes going
    // back instant. Nothing goes stale after an action of one's own: every
    // Server Action calls `revalidatePath`, which empties that cache.
    staleTimes: { dynamic: 30, static: 180 },
  },
  async headers() {
    return [{ source: '/:path*', headers: securityHeaders }];
  },
};

export default nextConfig;
