import type { Metadata } from 'next';
import Link from 'next/link';
import { Coins, Landmark, Plus, Wallet } from 'lucide-react';
import { requireOwnerPage } from '@/shared/auth';
import { formatMonthTitle, formatShortDate } from '@/shared/dates';
import { Button, Card, CardContent, EmptyState, HeroMetric, List, Metric, Money, PageContainer, PageHeader, Row, Section } from '@/shared/ui';
import { getFinanceOverview } from '@/modules/finance/queries';
import { accountTypeLabel } from '@/modules/finance/labels';
import { TransactionList } from '@/modules/finance/components/transaction-list';

export const metadata: Metadata = { title: 'Finanzas' };
export const dynamic = 'force-dynamic';

/**
 * The OWNER's own money: accounts, what the client's payments put in them,
 * what went out. There is no "record income" here any more: the OWNER's
 * other income is out of this app's active flow (0038), and the client's
 * payments arrive through Pagos.
 */
export default async function FinancePage() {
  const session = await requireOwnerPage();
  const data = await getFinanceOverview(session);
  const net = data.monthIncomeMinor - data.monthRefundsMinor - data.monthExpensesMinor;

  return (
    <PageContainer width="wide">
      <PageHeader title="Finanzas" description="Tu dinero: dónde está, qué ha entrado del acuerdo y qué ha salido." />

      <div className="grid gap-4 lg:grid-cols-[1fr_1fr]">
        <Card>
          <CardContent className="space-y-4">
            <HeroMetric label="Saldo en cuentas" value={data.totalBalanceMinor} />
            <div className="grid grid-cols-3 gap-3 border-t border-border pt-3">
              <Metric label={`Cobrado en ${formatMonthTitle(data.month)}`} value={data.monthIncomeMinor - data.monthRefundsMinor} tone="positive" />
              <Metric label="Gastos del mes" value={data.monthExpensesMinor} />
              <Metric label="Neto" value={net} tone={net >= 0 ? 'positive' : 'warning'} />
            </div>
            <div className="grid grid-cols-2 gap-2">
              <Button asChild variant="secondary" size="sm">
                <Link href="/finanzas/gastos/nuevo">
                  <Coins aria-hidden />
                  Gasto
                </Link>
              </Button>
              <Button asChild variant="secondary" size="sm">
                <Link href="/finanzas/cuentas">
                  <Wallet aria-hidden />
                  Cuentas
                </Link>
              </Button>
            </div>
          </CardContent>
        </Card>

        <Section
          title="Cuentas"
          className="pt-0"
          action={
            <Link href="/finanzas/cuentas" className="text-sm text-accent">
              Gestionar y conciliar
            </Link>
          }
        >
          {data.accounts.length === 0 ? (
            <List>
              <EmptyState
                icon={<Wallet />}
                title="Todavía no tienes ninguna cuenta."
                action={
                  <Button asChild size="sm">
                    <Link href="/finanzas/cuentas/nueva">
                      <Plus aria-hidden />
                      Crear cuenta
                    </Link>
                  </Button>
                }
              />
            </List>
          ) : (
            <List>
              {data.accounts.map((account) => (
                <Row
                  key={account.id}
                  href="/finanzas/cuentas"
                  leading={<Landmark aria-hidden />}
                  title={account.name}
                  subtitle={accountTypeLabel(account.type)}
                  trailing={<Money value={account.balance_minor} className="text-sm font-semibold" />}
                />
              ))}
            </List>
          )}
        </Section>
      </div>

      <Section
        title="Últimos movimientos"
        action={
          <Link href="/finanzas/gastos" className="text-sm text-accent">
            Ver todos
          </Link>
        }
      >
        {data.recent.length === 0 ? (
          <List>
            <EmptyState
              icon={<Coins />}
              title="Todavía no hay movimientos."
              description="Los cobros del acuerdo aparecen aquí solos cuando registras un pago; los gastos los anotas tú."
              action={
                <Button asChild size="sm">
                  <Link href="/finanzas/gastos/nuevo">Registrar gasto</Link>
                </Button>
              }
            />
          </List>
        ) : (
          <TransactionList transactions={data.recent} />
        )}
      </Section>

      <p className="flex flex-wrap justify-center gap-x-6 pt-8 text-center text-sm">
        <Link href="/finanzas/extras" className="text-accent" data-testid="extras-link">
          Extras del cliente
        </Link>
        <Link href="/ajustes/categorias" className="text-accent">
          Categorías de gasto
        </Link>
      </p>

      <p className="pt-3 text-center text-xs text-faint">
        Datos al {formatShortDate(data.today)} · zona horaria {session.timezone}
      </p>
    </PageContainer>
  );
}
