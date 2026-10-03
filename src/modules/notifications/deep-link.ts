import type { Role } from '@/shared/auth/types';
import { isInternalPath } from '@/shared/validation/internal-path';

/**
 * Where a notification opens, for the person reading it.
 *
 * The database writes CLIENT routes for CLIENT notifications since 0036 and
 * the older rows were rewritten, so this is a last line: a notification that
 * somehow still carries an OWNER route is shown to a CLIENT at the CLIENT
 * equivalent, and an OWNER is never sent to `/cliente/*`, which would bounce.
 */
export function deepLinkFor(link: string | null, role: Role): string | null {
  if (!isInternalPath(link)) return null;
  if (role === 'CLIENT') {
    if (link.startsWith('/cliente')) return link;
    if (link === '/pagos' || link.startsWith('/pagos/')) return `/cliente${link}`;
    if (link === '/semanas' || link.startsWith('/semanas/')) return `/cliente${link}`;
    if (link.startsWith('/dias-cancelados/')) return `/cliente${link}`;
    if (link === '/mas') return '/cliente/avisos';
    // Anything else is an OWNER-only place the CLIENT cannot open.
    return null;
  }
  if (link.startsWith('/cliente/pagos')) return link.replace(/^\/cliente/, '');
  if (link.startsWith('/cliente/semanas')) return link.replace(/^\/cliente/, '');
  if (link.startsWith('/cliente/dias-cancelados')) return link.replace(/^\/cliente/, '');
  if (link.startsWith('/cliente')) return '/mas';
  return link;
}
