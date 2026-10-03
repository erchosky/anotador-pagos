import type { Metadata } from 'next';
import Link from 'next/link';
import { CalendarX2 } from 'lucide-react';
import { requireClientPage } from '@/shared/auth';
import { isMonthKey, todayInWorkspace } from '@/shared/dates';
import { Button, PageContainer, PageHeader } from '@/shared/ui';
import { getCoverageData } from '@/modules/coverage/queries';
import { CoverageCalendar } from '@/modules/coverage/components/coverage-calendar';

export const metadata: Metadata = { title: 'Calendario' };
export const dynamic = 'force-dynamic';

/** The same calendar, over the weeks the CLIENT can see and with no OWNER actions. */
export default async function ClientCalendarPage({ searchParams }: { searchParams: Promise<{ mes?: string }> }) {
  const session = await requireClientPage();
  const { mes } = await searchParams;
  const today = todayInWorkspace(new Date(), session.timezone);
  const month = isMonthKey(mes) ? mes : today.slice(0, 7);
  const data = await getCoverageData(session);

  return (
    <PageContainer width="full">
      <PageHeader
        title="Calendario"
        description="Qué cuotas has pagado, cuáles faltan y hasta cuándo estás al día."
        actions={
          <Button asChild size="sm" variant="secondary">
            <Link href="/cliente/dias-cancelados">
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
        basePath="/cliente/calendario"
        routes={{ weekBase: '/cliente/semanas', payments: '/cliente/pagos', dayCancellationBase: '/cliente/dias-cancelados' }}
      />
    </PageContainer>
  );
}
