import { createReadStream } from 'node:fs';
import { realpath, stat } from 'node:fs/promises';
import { resolveInside } from '@/shared/storage/safe-path';
import { type NextRequest, NextResponse } from 'next/server';

/**
 * Development-only file server.
 *
 * Mirrors the production signed-URL contract: the URL carries an expiry and an
 * HMAC, and the route refuses anything else (ADR-014). In production the
 * equivalent URLs are issued by Supabase Storage and never reach this route.
 */
export async function GET(
  request: NextRequest,
  context: { params: Promise<{ path: string[] }> },
): Promise<Response> {
  if (process.env.NODE_ENV === 'production') {
    return new NextResponse('Not found', { status: 404 });
  }

  const { verifyPathSignature, STORAGE_ROOT } = await import('@/shared/storage/filesystem-storage');
  const { path } = await context.params;
  const objectPath = path.join('/');

  const expiresAt = Number(request.nextUrl.searchParams.get('exp'));
  const signature = request.nextUrl.searchParams.get('sig') ?? '';

  if (!verifyPathSignature(objectPath, expiresAt, signature)) {
    return new NextResponse('Forbidden', { status: 403 });
  }

  const target = resolveInside(STORAGE_ROOT, objectPath);
  if (!target) {
    return new NextResponse('Forbidden', { status: 403 });
  }

  try {
    // A symlink planted under the root must not lead outside it either.
    const realRoot = await realpath(STORAGE_ROOT);
    const real = await realpath(target);
    if (!real.startsWith(`${realRoot}/`)) {
      return new NextResponse('Forbidden', { status: 403 });
    }
    const info = await stat(real);
    const stream = createReadStream(real);
    return new NextResponse(stream as unknown as ReadableStream, {
      headers: {
        'Content-Length': String(info.size),
        'Cache-Control': 'private, max-age=60',
        'X-Content-Type-Options': 'nosniff',
      },
    });
  } catch {
    return new NextResponse('Not found', { status: 404 });
  }
}
