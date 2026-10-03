import { get } from '@vercel/blob';
import { NextResponse, type NextRequest } from 'next/server';
import { getSession } from '@/shared/auth';
import { serverEnv } from '@/shared/env';
import { BACKUP_PREFIX } from '@/modules/exports/scheduled-backup';

/**
 * OWNER only: downloads one of the weekly copies kept in the private Vercel
 * Blob store. The name must be one of ours (`copias/copia-anotador-….zip`);
 * nothing else in the store can be reached through here.
 */
export async function GET(request: NextRequest): Promise<Response> {
  const session = await getSession();
  if (!session) return NextResponse.json({ error: 'No autenticado.' }, { status: 401 });
  if (session.role !== 'OWNER') return NextResponse.json({ error: 'No autorizado.' }, { status: 403 });

  const token = serverEnv().BLOB_READ_WRITE_TOKEN;
  const name = request.nextUrl.searchParams.get('archivo') ?? '';
  if (!token || !/^copias\/copia-anotador-[0-9TZ-]+\.zip$/.test(name) || !name.startsWith(BACKUP_PREFIX)) {
    return NextResponse.json({ error: 'No encontrado.' }, { status: 404 });
  }

  const blob = await get(name, { access: 'private', token }).catch(() => null);
  if (!blob || blob.statusCode !== 200 || !blob.stream) {
    return NextResponse.json({ error: 'No encontrado.' }, { status: 404 });
  }

  return new NextResponse(blob.stream, {
    headers: {
      'Content-Type': 'application/zip',
      'Content-Disposition': `attachment; filename="${name.slice(BACKUP_PREFIX.length)}"`,
      'Cache-Control': 'private, no-store',
    },
  });
}

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';
