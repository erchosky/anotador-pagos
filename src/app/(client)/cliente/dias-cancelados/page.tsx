import type { Metadata } from 'next';
import { CalendarX2 } from 'lucide-react';
import { requireClientPage } from '@/shared/auth';
import { EmptyState, List, PageContainer, PageHeader, Section } from '@/shared/ui';
import { listDayCancellations } from '@/modules/day-cancellations/queries';
import { DayCancellationList } from '@/modules/day-cancellations/components/day-cancellation-list';

export const metadata: Metadata = { title: 'Días cancelados' };
export const dynamic = 'force-dynamic';

/** The days the OWNER did not charge the CLIENT, with the reason, for both to remember. */
export default async function ClientDayCancellationsPage() {
  const session = await requireClientPage();
  const tickets = await listDayCancellations(session);
  const pending = tickets.filter((ticket) => ticket.status === 'PENDING');
  const rest = tickets.filter((ticket) => ticket.status !== 'PENDING');

  return (
    <PageContainer>
      <PageHeader title="Días cancelados" description="Días que no se te han cobrado, y por qué." />

      {tickets.length === 0 ? (
        <List>
          <EmptyState icon={<CalendarX2 aria-hidden />} title="No hay días cancelados." />
        </List>
      ) : null}

      {pending.length > 0 ? (
        <Section title="Por firmar">
          <DayCancellationList tickets={pending} basePath="/cliente/dias-cancelados" />
        </Section>
      ) : null}

      {rest.length > 0 ? (
        <Section title="Historial">
          <DayCancellationList tickets={rest} basePath="/cliente/dias-cancelados" />
        </Section>
      ) : null}
    </PageContainer>
  );
}
