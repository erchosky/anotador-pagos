import type { Metadata } from 'next';
import Link from 'next/link';
import { CalendarX2 } from 'lucide-react';
import { requireOwnerPage } from '@/shared/auth';
import { isMonthKey, todayInWorkspace } from '@/shared/dates';
import { Button, PageContainer, PageHeader } from '@/shared/ui';
import { getCoverageData } from '@/modules/coverage/queries';
import { CoverageCalendar } from '@/modules/coverage/components/coverage-calendar';

export const metadata: Metadata = { title: 'Calendario' };
export const dynamic = 'force-dynamic';

export default async function CoverageCalendarPage({ searchParams }: { searchParams: Promise<{ mes?: string }> }) {
  const session = await requireOwnerPage();
  const { mes } = await searchParams;
  const today = todayInWorkspace(new Date(), session.timezone);
  const month = isMonthKey(mes) ? mes : today.slice(0, 7);
  const data = await getCoverageData(session);

  return (
    <PageContainer width="full">
      <PageHeader
        title="Calendario"
        description={
          data.clientName
            ? `Qué cuotas ha cubierto ${data.clientName}, hasta cuándo está pagado y qué falta.`
            : 'Qué cuotas están cubiertas, hasta cuándo está pagado y qué falta.'
        }
        actions={
          <Button asChild size="sm" variant="secondary">
            <Link href="/dias-cancelados">
              <CalendarX2 aria-hidden />
              Días cancelados
            </Link>
          </Button>
        }
      />
      <CoverageCalendar
        data={data}
        month={month}
        today={today}
        basePath="/calendario"
        routes={{ weekBase: '/semanas', payments: '/pagos', recordPaymentBase: '/pagos/nuevo?semana=', dayCancellationBase: '/dias-cancelados' }}
      />
    </PageContainer>
  );
}
