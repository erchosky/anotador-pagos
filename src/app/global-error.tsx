'use client';

/**
 * The last resort: the root layout itself failed, so nothing of the app's
 * styling or shell can be assumed. Plain HTML, plain Spanish, one button.
 */
export default function GlobalError({ error, reset }: { error: Error & { digest?: string }; reset: () => void }) {
  return (
    <html lang="es">
      <body style={{ fontFamily: 'system-ui, sans-serif', padding: '3rem 1.25rem', textAlign: 'center' }}>
        <h1 style={{ fontSize: '1.125rem', margin: '0 0 0.5rem' }}>Algo ha salido mal</h1>
        <p style={{ color: '#666', margin: '0 auto 1.5rem', maxWidth: '40ch' }}>
          No hemos podido cargar la aplicación. Tus datos están a salvo.
        </p>
        <button
          type="button"
          onClick={reset}
          style={{ padding: '0.75rem 1.25rem', borderRadius: '0.5rem', border: '1px solid #ccc', background: '#fff' }}
        >
          Reintentar
        </button>
        {error.digest ? (
          <p style={{ color: '#999', fontSize: '0.75rem', marginTop: '1.5rem' }}>Referencia: {error.digest}</p>
        ) : null}
      </body>
    </html>
  );
}
