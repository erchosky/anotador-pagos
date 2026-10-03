import type { Metadata } from 'next';
import Link from 'next/link';
import { ArrowLeft, Briefcase, User } from 'lucide-react';
import { requireOwnerPage } from '@/shared/auth';
import { formatShortDate, dateOnlyOf } from '@/shared/dates';
import { Badge, Button, List, PageContainer, PageHeader } from '@/shared/ui';
import { listMembers } from '@/modules/auth/queries';

export const metadata: Metadata = { title: 'Personas' };
export const dynamic = 'force-dynamic';

const ROLE_LABELS = { OWNER: 'Propietario', CLIENT: 'Cliente' } as const;

export default async function PeoplePage() {
  const session = await requireOwnerPage();
  // Two fixed accounts, administered from the server (`pnpm account:create`).
  // There is no invitation flow: 0052 removed it from the schema altogether.
  const members = await listMembers(session);

  return (
    <PageContainer>
      <div className="pb-3">
        <Button asChild variant="ghost" size="sm" className="-ml-2">
          <Link href="/ajustes">
            <ArrowLeft aria-hidden />
            Ajustes
          </Link>
        </Button>
      </div>

      <PageHeader
        title="Personas"
        description="Las dos cuentas que usan esta aplicación. Se administran desde el servidor; aquí no se crean ni se invitan."
      />

      <List>
        {members.map((member) => (
          <div key={member.user_id} className="flex items-start gap-3 px-4 py-3.5">
            <div className="mt-0.5 text-muted">
              {member.role === 'OWNER' ? (
                <Briefcase aria-hidden className="size-[18px]" />
              ) : (
                <User aria-hidden className="size-[18px]" />
              )}
            </div>

            <div className="min-w-0 flex-1">
              <p className="flex items-center gap-2 text-sm font-medium">
                {member.display_name}
                {member.is_self ? <span className="text-xs font-normal text-muted">· tú</span> : null}
              </p>
              <p className="truncate text-sm text-muted">
                {member.username ? `@${member.username}` : 'Sin usuario asignado'}
                {member.email ? ` · ${member.email}` : ''}
              </p>
              <p className="text-xs text-faint">
                Desde el {formatShortDate(dateOnlyOf(member.created_at, session.timezone))}
              </p>
            </div>

            <div className="flex shrink-0 flex-col items-end gap-1">
              <Badge tone={member.role === 'OWNER' ? 'accent' : 'neutral'}>{ROLE_LABELS[member.role]}</Badge>
              <Badge tone={member.status === 'ACTIVE' ? 'positive' : 'danger'}>
                {member.status === 'ACTIVE' ? 'Activa' : 'Revocada'}
              </Badge>
            </div>
          </div>
        ))}
      </List>
    </PageContainer>
  );
}
