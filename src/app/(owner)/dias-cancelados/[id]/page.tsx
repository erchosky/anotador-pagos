import type { Metadata } from 'next';
import Link from 'next/link';
import { notFound } from 'next/navigation';
import { ArrowLeft } from 'lucide-react';
import { requireOwnerPage } from '@/shared/auth';
import { Button, Card, CardContent, PageContainer, PageHeader, Section } from '@/shared/ui';
import { dayCancellationSignatureUrl, getDayCancellation } from '@/modules/day-cancellations/queries';
import { DayCancellationTicket } from '@/modules/day-cancellations/components/day-cancellation-ticket';
import { OwnerTicketActions } from '@/modules/day-cancellations/components/owner-ticket-actions';

export const metadata: Metadata = { title: 'Días cancelados' };
export const dynamic = 'force-dynamic';

export default async function DayCancellationPage({ params }: { params: Promise<{ id: string }> }) {
  const session = await requireOwnerPage();
  const { id } = await params;
  if (!/^[0-9a-f-]{36}$/i.test(id)) notFound();
  const ticket = await getDayCancellation(session, id);
  if (!ticket) notFound();
  const signatureUrl = ticket.confirmed_at ? await dayCancellationSignatureUrl(session, id) : null;

  return (
    <PageContainer>
      <div className="pb-3">
        <Button asChild variant="ghost" size="sm" className="-ml-2">
          <Link href="/dias-cancelados">
            <ArrowLeft aria-hidden />
            Días cancelados
          </Link>
        </Button>
      </div>

      <PageHeader title="Ticket de días cancelados" />

      <DayCancellationTicket ticket={ticket} timezone={session.timezone} />

      <Section>
        <OwnerTicketActions id={ticket.id} status={ticket.status} clientName={ticket.client_name} />
      </Section>

      {ticket.confirmed_at ? (
        <Section title="Lo que firmó">
          <Card>
            <CardContent className="space-y-3">
              <p className="text-sm leading-relaxed">{ticket.statement_text}</p>
              {signatureUrl ? (
                // eslint-disable-next-line @next/next/no-img-element -- a short-lived signed URL, not a static asset
                <img src={signatureUrl} alt={`Firma de ${ticket.client_name ?? 'el cliente'}`} className="h-28 w-auto rounded-sm border border-border bg-white" />
              ) : (
                <p className="text-xs text-muted">No se ha podido cargar la imagen de la firma.</p>
              )}
            </CardContent>
          </Card>
        </Section>
      ) : null}
    </PageContainer>
  );
}
