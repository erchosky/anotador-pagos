import type { Metadata } from 'next';
import Link from 'next/link';
import { ArrowLeft } from 'lucide-react';
import { requireOwnerPage } from '@/shared/auth';
import { todayInWorkspace } from '@/shared/dates';
import { Button, PageContainer, PageHeader } from '@/shared/ui';
import { AccountForm } from '@/modules/finance/components/account-form';

export const metadata: Metadata = { title: 'Nueva cuenta' };

export default async function NewAccountPage() {
  const session = await requireOwnerPage();
  const today = todayInWorkspace(new Date(), session.timezone);

  return (
    <PageContainer width="narrow">
      <div className="pb-3">
        <Button asChild variant="ghost" size="sm" className="-ml-2">
          <Link href="/finanzas/cuentas">
            <ArrowLeft aria-hidden />
            Cuentas
          </Link>
        </Button>
      </div>
      <PageHeader title="Nueva cuenta" description="Dónde guardas o recibes dinero." />
      <AccountForm today={today} />
    </PageContainer>
  );
}
