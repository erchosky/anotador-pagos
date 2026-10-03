import { randomUUID } from 'node:crypto';
import type { Metadata } from 'next';
import Link from 'next/link';
import { ArrowLeft } from 'lucide-react';
import { requireOwnerPage } from '@/shared/auth';
import { todayInWorkspace } from '@/shared/dates';
import { Button, EmptyState, List, PageContainer, PageHeader } from '@/shared/ui';
import {
  getLastExpenseAccount,
  listAccounts,
  listCategories,
  listSourceFundsByAccount,
} from '@/modules/finance/queries';
import { ExpenseForm } from '@/modules/finance/components/expense-form';

export const metadata: Metadata = { title: 'Registrar gasto' };
export const dynamic = 'force-dynamic';

export default async function NewExpensePage() {
  const session = await requireOwnerPage();
  const [accounts, categories, fundsByAccount, lastAccountId] = await Promise.all([
    listAccounts(session),
    listCategories(session),
    listSourceFundsByAccount(session),
    getLastExpenseAccount(session),
  ]);
  const today = todayInWorkspace(new Date(), session.timezone);

  return (
    <PageContainer width="narrow">
      <div className="pb-3">
        <Button asChild variant="ghost" size="sm" className="-ml-2">
          <Link href="/finanzas">
            <ArrowLeft aria-hidden />
            Finanzas
          </Link>
        </Button>
      </div>

      <PageHeader title="Registrar gasto" />

      {accounts.length === 0 ? (
        <List>
          <EmptyState
            title="Necesitas una cuenta antes de registrar un gasto."
            action={
              <Button asChild size="sm">
                <Link href="/finanzas/cuentas/nueva">Crear cuenta</Link>
              </Button>
            }
          />
        </List>
      ) : (
        <ExpenseForm
          accounts={accounts}
          categories={categories.filter((category) => !category.archived_at)}
          fundsByAccount={fundsByAccount}
          today={today}
          idempotencyKey={randomUUID()}
          defaultAccountId={lastAccountId}
        />
      )}
    </PageContainer>
  );
}
