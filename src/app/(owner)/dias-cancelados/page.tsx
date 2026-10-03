import type { Metadata } from 'next';
import Link from 'next/link';
import { CalendarX2, Plus } from 'lucide-react';
import { requireOwnerPage } from '@/shared/auth';
import { Button, EmptyState, List, PageContainer, PageHeader, Section } from '@/shared/ui';
import { listDayCancellations } from '@/modules/day-cancellations/queries';
import { DayCancellationList } from '@/modules/day-cancellations/components/day-cancellation-list';

export const metadata: Metadata = { title: 'Días cancelados' };
export const dynamic = 'force-dynamic';

/** Every ticket of days not charged, the ones waiting for a signature first. */
export default async function DayCancellationsPage() {
  const session = await requireOwnerPage();
  const tickets = await listDayCancellations(session);
  const pending = tickets.filter((ticket) => ticket.status === 'PENDING');
  const rest = tickets.filter((ticket) => ticket.status !== 'PENDING');

  return (
    <PageContainer>
      <PageHeader
        title="Días cancelados"
        description="Días que decides no cobrar. Cuentan cuando tu cliente firma el ticket."
        actions={
          <Button asChild size="sm">
            <Link href="/dias-cancelados/nuevo">
              <Plus aria-hidden />
              Cancelar días
            </Link>
          </Button>
        }
      />

      {tickets.length === 0 ? (
        <List>
          <EmptyState
            icon={<CalendarX2 aria-hidden />}
            title="No has cancelado ningún día."
            description="Si unos días no se van a cobrar (enfermedad, un viaje…), regístralo aquí: queda anotado con el motivo y lo firma tu cliente."
          />
        </List>
      ) : null}

      {pending.length > 0 ? (
        <Section title="Esperando firma">
          <DayCancellationList tickets={pending} basePath="/dias-cancelados" />
        </Section>
      ) : null}

      {rest.length > 0 ? (
        <Section title="Historial">
          <DayCancellationList tickets={rest} basePath="/dias-cancelados" />
        </Section>
      ) : null}
    </PageContainer>
  );
}
