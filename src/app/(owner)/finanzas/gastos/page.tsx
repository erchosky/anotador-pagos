import type { Metadata } from 'next';
import Link from 'next/link';
import { Coins, Plus, X } from 'lucide-react';
import { requireOwnerPage } from '@/shared/auth';
import { Button, Chip, ChipRow, EmptyState, List, PageContainer, PageHeader, Pager } from '@/shared/ui';
import type { AppRoute } from '@/shared/ui/routes';
import { withParams } from '@/shared/ui/query-params';
import { listAccounts, listCategories, listTransactions } from '@/modules/finance/queries';
import { TransactionList } from '@/modules/finance/components/transaction-list';

export const metadata: Metadata = { title: 'Movimientos' };
export const dynamic = 'force-dynamic';

const TYPE_FILTERS = [
  { value: undefined, label: 'Todos' },
  { value: 'EXPENSE', label: 'Gastos' },
  { value: 'INCOME', label: 'Cobros' },
  { value: 'TRANSFER', label: 'Transferencias' },
  { value: 'ADJUSTMENT', label: 'Conciliaciones' },
  { value: 'REFUND', label: 'Reembolsos' },
] as const;

type Params = { tipo?: string; categoria?: string; cuenta?: string; buscar?: string; mes?: string; cursor?: string };

export default async function TransactionsPage({ searchParams }: { searchParams: Promise<Params> }) {
  const session = await requireOwnerPage();
  const filters = await searchParams;

  const [page, categories, accounts] = await Promise.all([
    listTransactions(session, {
      type: filters.tipo,
      categoryId: filters.categoria,
      accountId: filters.cuenta,
      search: filters.buscar,
      month: filters.mes,
      cursor: filters.cursor,
    }),
    listCategories(session),
    listAccounts(session, true),
  ]);

  const anyFilter = Boolean(filters.tipo || filters.categoria || filters.cuenta || filters.buscar || filters.mes);
  // Changing a filter always drops the cursor: page two of the old question is
  // nobody's answer (§19, §33).
  const href = (patch: Record<string, string | null | undefined>) =>
    withParams('/finanzas/gastos', filters, patch, { drop: ['cursor'] }) as AppRoute;


  return (
    <PageContainer width="wide">
      <PageHeader
        title="Movimientos"
        description="Gastos, cobros del acuerdo y conciliaciones."
        actions={
          <Button asChild size="sm">
            <Link href="/finanzas/gastos/nuevo">
              <Plus aria-hidden />
              Gasto
            </Link>
          </Button>
        }
      />

      {/* The search form carries every other filter as hidden fields, so
          searching never resets the type or the category. */}
      <form className="pb-3" action="/finanzas/gastos" role="search">
        <input
          type="search"
          name="buscar"
          defaultValue={filters.buscar ?? ''}
          placeholder="Buscar en descripciones y notas"
          aria-label="Buscar movimientos"
          className="h-10 w-full rounded-sm border border-border bg-surface px-3 text-sm placeholder:text-faint focus-visible:border-accent focus-visible:outline-none"
        />
        {filters.tipo ? <input type="hidden" name="tipo" value={filters.tipo} /> : null}
        {filters.categoria ? <input type="hidden" name="categoria" value={filters.categoria} /> : null}
        {filters.cuenta ? <input type="hidden" name="cuenta" value={filters.cuenta} /> : null}
        {filters.mes ? <input type="hidden" name="mes" value={filters.mes} /> : null}
      </form>

      <ChipRow className="mb-2" data-testid="movement-filters">
        {TYPE_FILTERS.map((filter) => (
          <Chip key={filter.label} href={href({ tipo: filter.value ?? null })} selected={(filters.tipo ?? undefined) === filter.value}>
            {filter.label}
          </Chip>
        ))}
      </ChipRow>

      <ChipRow className="mb-4">
        {categories
          .filter((category) => !category.archived_at && category.usage_count > 0)
          .map((category) => (
            <Chip
              key={category.id}
              href={href({ categoria: filters.categoria === category.id ? null : category.id })}
              selected={filters.categoria === category.id}
            >
              {category.name}
            </Chip>
          ))}
        {accounts.map((account) => (
          <Chip
            key={account.id}
            href={href({ cuenta: filters.cuenta === account.id ? null : account.id })}
            selected={filters.cuenta === account.id}
          >
            {account.name}
          </Chip>
        ))}
        {anyFilter ? (
          <Link href="/finanzas/gastos" className="inline-flex h-9 shrink-0 items-center gap-1 px-2 text-sm text-accent">
            <X aria-hidden className="size-3.5" />
            Limpiar filtros
          </Link>
        ) : null}
      </ChipRow>

      {page.transactions.length === 0 ? (
        <List>
          <EmptyState
            icon={<Coins />}
            title={anyFilter ? 'No hay movimientos con este filtro.' : 'Todavía no hay movimientos.'}
            description={anyFilter ? 'Prueba a quitar filtros.' : 'Los cobros del acuerdo aparecen aquí solos; los gastos los anotas tú.'}
            action={
              <Button asChild size="sm" variant={anyFilter ? 'secondary' : 'primary'}>
                <Link href={anyFilter ? '/finanzas/gastos' : '/finanzas/gastos/nuevo'}>
                  {anyFilter ? 'Limpiar filtros' : 'Registrar gasto'}
                </Link>
              </Button>
            }
          />
        </List>
      ) : (
        <>
          <TransactionList transactions={page.transactions} />
          <Pager
            shown={page.transactions.length}
            total={page.total}
            noun="movimientos"
            nextHref={page.nextCursor ? withParams('/finanzas/gastos', filters, { cursor: page.nextCursor }) : null}
          />
        </>
      )}
    </PageContainer>
  );
}
