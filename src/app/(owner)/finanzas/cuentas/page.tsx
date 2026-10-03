import { randomUUID } from 'node:crypto';
import type { Metadata } from 'next';
import Link from 'next/link';
import { Landmark, Plus } from 'lucide-react';
import { requireOwnerPage } from '@/shared/auth';
import { todayInWorkspace } from '@/shared/dates';
import { Button, Card, CardContent, EmptyState, List, Money, PageContainer, PageHeader } from '@/shared/ui';
import { listAccounts } from '@/modules/finance/queries';
import { accountTypeLabel } from '@/modules/finance/labels';
import { ReconcileForm } from '@/modules/finance/components/reconcile-form';
import { ArchiveAccountButton, RestoreAccountButton } from '@/modules/finance/components/archive-account-button';

export const metadata: Metadata = { title: 'Cuentas' };
export const dynamic = 'force-dynamic';

export default async function AccountsPage() {
  const session = await requireOwnerPage();
  const accounts = await listAccounts(session, true);
  const today = todayInWorkspace(new Date(), session.timezone);
  const active = accounts.filter((account) => !account.archived_at);
  const archived = accounts.filter((account) => account.archived_at);

  return (
    <PageContainer width="wide">
      <PageHeader
        title="Cuentas"
        description="Dónde está tu dinero."
        actions={
          <Button asChild size="sm">
            <Link href="/finanzas/cuentas/nueva">
              <Plus aria-hidden />
              Nueva
            </Link>
          </Button>
        }
      />

      {active.length === 0 ? (
        <List>
          <EmptyState
            icon={<Landmark />}
            title="Todavía no tienes ninguna cuenta."
            description="Crea PayPal, tu banco o efectivo para empezar a seguir tu dinero."
            action={
              <Button asChild size="sm">
                <Link href="/finanzas/cuentas/nueva">Crear cuenta</Link>
              </Button>
            }
          />
        </List>
      ) : (
        <div className="space-y-3">
          {active.map((account) => (
            <Card key={account.id}>
              <CardContent className="space-y-3">
                <div className="flex items-start justify-between gap-3">
                  <div>
                    <p className="text-sm font-semibold">{account.name}</p>
                    <p className="text-xs text-muted">{accountTypeLabel(account.type)}</p>
                  </div>
                  <Money value={account.balance_minor} className="text-lg font-semibold" />
                </div>
                <div className="flex flex-wrap items-center gap-2">
                  <ReconcileForm
                    accountId={account.id}
                    accountName={account.name}
                    currentBalanceMinor={account.balance_minor}
                    today={today}
                    idempotencyKey={randomUUID()}
                  />
                  <ArchiveAccountButton accountId={account.id} accountName={account.name} />
                </div>
              </CardContent>
            </Card>
          ))}
        </div>
      )}

      {archived.length > 0 ? (
        <section className="pt-8">
          <h2 className="pb-2 text-sm font-semibold uppercase tracking-wide text-muted">Archivadas</h2>
          <p className="pb-2 text-xs text-muted">
            Archivar no borra nada: los movimientos antiguos siguen contando en tu histórico, y puedes recuperarla cuando quieras.
          </p>
          <List>
            {archived.map((account) => (
              <div key={account.id} className="flex items-center justify-between gap-3 px-4 py-3">
                <span className="min-w-0 flex-1 truncate text-sm text-muted">{account.name}</span>
                <Money value={account.balance_minor} className="text-sm text-muted" />
                <RestoreAccountButton accountId={account.id} />
              </div>
            ))}
          </List>
        </section>
      ) : null}
    </PageContainer>
  );
}
