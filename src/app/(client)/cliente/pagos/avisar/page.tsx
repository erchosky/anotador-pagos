import type { Metadata } from 'next';
import Link from 'next/link';
import { ArrowLeft } from 'lucide-react';
import { query, requireClientPage } from '@/shared/auth';
import { todayInWorkspace } from '@/shared/dates';
import { Button, PageContainer, PageHeader, Section } from '@/shared/ui';
import { clientPaymentMethods, listPaymentNotices } from '@/modules/payment-notices/queries';
import { NoticeForm } from '@/modules/payment-notices/components/notice-form';
import { NoticeList } from '@/modules/payment-notices/components/notice-list';

export const metadata: Metadata = { title: 'Avisar de un pago' };
export const dynamic = 'force-dynamic';

export default async function NoticePage() {
  const session = await requireClientPage();
  const today = todayInWorkspace(new Date(), session.timezone);
  const [methods, notices, context] = await Promise.all([
    clientPaymentMethods(session),
    listPaymentNotices(session),
    // What they most likely paid: what is overdue, or else the installment in progress.
    query(session, (db) =>
      db.one<{ suggested: number | null }>(
        `select (select case when (s ->> 'outstanding_minor')::int > 0 then (s ->> 'outstanding_minor')::int
                             else nullif((s -> 'current_week' ->> 'outstanding_minor')::int, 0) end
                   from (select public.coverage_summary(a.id) as s from public.client_agreements a
                          where a.workspace_id = $1 order by a.starts_on desc limit 1) x) as suggested`,
        [session.workspaceId],
      ),
    ),
  ]);

  return (
    <PageContainer>
      <div className="pb-3">
        <Button asChild variant="ghost" size="sm" className="-ml-2">
          <Link href="/cliente/pagos">
            <ArrowLeft aria-hidden />
            Pagos
          </Link>
        </Button>
      </div>
      <PageHeader title="Avisar de un pago" description="Si ya has pagado, avisa aquí. Se registra cuando el titular lo confirme." />

      <NoticeForm today={today} suggestedMinor={context?.suggested ?? null} methods={methods} />

      {notices.length > 0 ? (
        <Section title="Tus avisos">
          <NoticeList notices={notices} />
        </Section>
      ) : null}
    </PageContainer>
  );
}
