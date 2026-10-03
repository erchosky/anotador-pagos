import type { Metadata } from 'next';
import { Suspense } from 'react';
import { requireClientPage } from '@/shared/auth';
import Link from 'next/link';
import { Receipt } from 'lucide-react';
import { Button, PageContainer, PageHeader, SkeletonList } from '@/shared/ui';
import { getClientPayments, isClientPaymentFilter } from '@/modules/client/queries';
import { ClientPaymentList } from '@/modules/client/components/payment-list';

export const metadata: Metadata = { title: 'Pagos' };
export const dynamic = 'force-dynamic';

async function Content({ filter, page }: { filter: string | undefined; page: string | undefined }) {
  const session = await requireClientPage();
  const selected = isClientPaymentFilter(filter) ? filter : 'todos';
  const requested = Number(page);
  const data = await getClientPayments(session, {
    filter: selected,
    page: Number.isFinite(requested) && requested > 0 ? Math.floor(requested) : 1,
  });

  return <ClientPaymentList data={data} filter={selected} timezone={session.timezone} />;
}

/** Everything the CLIENT has paid, and what became of it. */
export default async function ClientPaymentsPage({
  searchParams,
}: {
  searchParams: Promise<{ filtro?: string; pagina?: string }>;
}) {
  const { filtro, pagina } = await searchParams;

  return (
    <PageContainer width="wide">
      <PageHeader
        title="Pagos"
        description="Todo lo que has pagado, cómo y qué cuotas cubrió."
        actions={
          <Button asChild size="sm">
            <Link href="/cliente/pagos/avisar">
              <Receipt aria-hidden />
              Ya he pagado
            </Link>
          </Button>
        }
      />
      <Suspense fallback={<SkeletonList rows={5} />}>
        <Content filter={filtro} page={pagina} />
      </Suspense>
    </PageContainer>
  );
}
