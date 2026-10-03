import type { Metadata } from 'next';
import Link from 'next/link';
import { notFound } from 'next/navigation';
import { ArrowLeft, Check, CircleAlert, Clock } from 'lucide-react';
import { query, requireClientPage } from '@/shared/auth';
import { Button, PageContainer, PageHeader, Section } from '@/shared/ui';
import { getDayCancellation } from '@/modules/day-cancellations/queries';
import { DayCancellationTicket } from '@/modules/day-cancellations/components/day-cancellation-ticket';
import { SignDayCancellation } from '@/modules/day-cancellations/components/sign-day-cancellation';
import { Notice } from '@/modules/confirmations/components/notice';

export const metadata: Metadata = { title: 'Días cancelados' };
export const dynamic = 'force-dynamic';

/**
 * The ticket, from the CLIENT's side: what is not charged, why, and — while
 * it waits — the signature that makes it count. The session says who is
 * signing; the database refuses anybody but the person it names.
 */
export default async function ClientDayCancellationPage({ params }: { params: Promise<{ id: string }> }) {
  const session = await requireClientPage();
  const { id } = await params;
  if (!/^[0-9a-f-]{36}$/i.test(id)) notFound();
  const ticket = await getDayCancellation(session, id);
  if (!ticket) notFound();

  if (ticket.status === 'PENDING') {
    await query(session, (db) => db.query('select public.mark_viewed($1, $2)', ['day_cancellation', id])).catch(() => undefined);
  }

  return (
    <PageContainer>
      <div className="pb-3">
        <Button asChild variant="ghost" size="sm" className="-ml-2">
          <Link href="/cliente/dias-cancelados">
            <ArrowLeft aria-hidden />
            Días cancelados
          </Link>
        </Button>
      </div>

      <PageHeader
        title="Días cancelados"
        description={
          ticket.status === 'PENDING'
            ? 'No se te van a cobrar estos días. Revísalo y fírmalo para que quede descontado.'
            : undefined
        }
      />

      <DayCancellationTicket ticket={ticket} timezone={session.timezone} />

      {ticket.status === 'PENDING' ? (
        <Section>
          <SignDayCancellation id={ticket.id} statement={ticket.statement_text} />
        </Section>
      ) : null}

      {ticket.status === 'CONFIRMED' ? (
        <div className="pt-4">
          <Notice
            icon={<Check aria-hidden />}
            title="Firmado"
            description="Estos días ya están descontados de tus cuotas."
          />
        </div>
      ) : null}

      {ticket.status === 'EXPIRED' ? (
        <div className="pt-4">
          <Notice icon={<Clock aria-hidden />} title="Este ticket ha caducado" description="Si sigue haciendo falta, recibirás uno nuevo." />
        </div>
      ) : null}

      {ticket.status === 'WITHDRAWN' ? (
        <div className="pt-4">
          <Notice icon={<CircleAlert aria-hidden />} title="Este ticket se ha retirado" description="No se ha descontado nada." />
        </div>
      ) : null}

      {ticket.status === 'ANNULLED' ? (
        <div className="pt-4">
          <Notice
            icon={<CircleAlert aria-hidden />}
            title="Estos días se han vuelto a cobrar"
            description={ticket.annul_reason ? `Motivo: ${ticket.annul_reason}` : 'Se anuló después de firmarlo.'}
          />
        </div>
      ) : null}
    </PageContainer>
  );
}
