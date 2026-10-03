import type { Metadata, Viewport } from 'next';
import { headers } from 'next/headers';
import { ServiceWorkerRegistration } from '@/shared/ui';
import './globals.css';

export const metadata: Metadata = {
  title: {
    default: 'Anotador Pagos',
    template: '%s · Anotador Pagos',
  },
  description: 'Aplicación privada de trabajo, cobros y finanzas.',
  robots: { index: false, follow: false, nocache: true },
  applicationName: 'Anotador Pagos',
  appleWebApp: { capable: true, statusBarStyle: 'default', title: 'Anotador' },
  manifest: '/manifest.webmanifest',
  icons: {
    icon: [
      { url: '/icons/icon-192.png', sizes: '192x192', type: 'image/png' },
      { url: '/icons/icon-512.png', sizes: '512x512', type: 'image/png' },
    ],
    apple: '/icons/apple-touch-icon.png',
  },
  formatDetection: { telephone: false },
};

export const viewport: Viewport = {
  width: 'device-width',
  initialScale: 1,
  viewportFit: 'cover',
  themeColor: [
    { media: '(prefers-color-scheme: light)', color: '#f7f8fa' },
    { media: '(prefers-color-scheme: dark)', color: '#141619' },
  ],
};

/**
 * Applies the stored theme before first paint so there is no flash. Kept inline
 * and tiny on purpose; it is the only inline script in the app.
 */
const themeScript = `
(function () {
  try {
    var stored = localStorage.getItem('theme');
    var prefersDark = window.matchMedia('(prefers-color-scheme: dark)').matches;
    if (stored === 'dark' || (stored !== 'light' && prefersDark)) {
      document.documentElement.classList.add('dark');
    }
  } catch (e) {}
})();
`;

export default async function RootLayout({ children }: { children: React.ReactNode }) {
  // Set by the proxy (src/proxy.ts); the script below is the only inline script in the app.
  const nonce = (await headers()).get('x-nonce') ?? undefined;

  return (
    <html lang="es" suppressHydrationWarning>
      <head>
        <script nonce={nonce} dangerouslySetInnerHTML={{ __html: themeScript }} />
      </head>
      <body className="min-h-dvh bg-bg text-text antialiased">
        {children}
        <ServiceWorkerRegistration />
      </body>
    </html>
  );
}
