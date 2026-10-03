import type { Metadata } from 'next';
import Link from 'next/link';
import { notFound } from 'next/navigation';
import { ArrowLeft, Receipt } from 'lucide-react';
import { requireOwnerPage } from '@/shared/auth';
import { formatDateTime, formatLongDate } from '@/shared/dates';
import { Badge, Button, Card, CardContent, Money, PageContainer, PageHeader, Section } from '@/shared/ui';
import { getTransaction } from '@/modules/finance/queries';
import { TRANSACTION_TYPE_LABELS as TYPE_LABELS } from '@/modules/finance/labels';
import { listEntityAttachments } from '@/modules/attachments/queries';
import { AttachmentPanel } from '@/modules/attachments/components/attachment-panel';
import { VoidTransactionButton } from '@/modules/finance/components/void-transaction-button';

export const metadata: Metadata = { title: 'Movimiento' };
export const dynamic = 'force-dynamic';

const EVENT_LABELS: Record<string, string> = {
  'expense.created': 'Gasto registrado',
  'income.created': 'Ingreso registrado',
  'transfer.created': 'Transferencia registrada',
  'account.adjusted': 'Conciliación',
  'expense.voided': 'Anulado',
  'income.voided': 'Anulado',
  'transaction.voided': 'Anulado',
  'attachment.linked': 'Archivo adjuntado',
  'attachment.unlinked': 'Archivo quitado',
};

/** A private movement of the OWNER's money. The CLIENT has no route here (BR-60). */
export default async function TransactionPage({ params }: { params: Promise<{ transactionId: string }> }) {
  const session = await requireOwnerPage();
  const { transactionId } = await params;
  const [transaction, attachments] = await Promise.all([
    getTransaction(session, transactionId),
    listEntityAttachments(session, 'FINANCE_TRANSACTION', transactionId),
  ]);
  if (!transaction) notFound();

  const sign = transaction.type === 'EXPENSE' || transaction.type === 'REFUND' ? -1 : transaction.type === 'TRANSFER' || transaction.type === 'ADJUSTMENT' ? 0 : 1;
  const returnPath = `/finanzas/movimientos/${transactionId}`;

  return (
    <PageContainer>
      <div className="pb-3">
        <Button asChild variant="ghost" size="sm" className="-ml-2">
          <Link href="/finanzas/gastos">
            <ArrowLeft aria-hidden />
            Movimientos
          </Link>
        </Button>
      </div>

      <PageHeader
        title={transaction.description ?? TYPE_LABELS[transaction.type] ?? 'Movimiento'}
        description={`${TYPE_LABELS[transaction.type] ?? transaction.type} · ${formatLongDate(transaction.occurred_on)}`}
        actions={
          transaction.status === 'ACTIVE' && !transaction.payment_id ? (
            <VoidTransactionButton transactionId={transaction.id} description={transaction.description ?? TYPE_LABELS[transaction.type] ?? 'este movimiento'} />
          ) : null
        }
      />

      <div className="grid gap-4 lg:grid-cols-[minmax(0,1fr)_320px]">
        <div className="min-w-0 space-y-4">
          <Card>
            <CardContent className="space-y-4">
              <div className="flex items-start justify-between gap-3">
                <Money
                  value={sign === 0 ? transaction.net_amount_minor : sign * transaction.net_amount_minor}
                  colored={sign !== 0}
                  signDisplay={sign === 0 ? 'never' : 'auto'}
                  className="text-3xl font-semibold tracking-tight"
                />
                <div className="flex flex-wrap justify-end gap-1.5">
                  {transaction.status === 'VOIDED' ? <Badge tone="danger">Anulado</Badge> : <Badge tone="positive">Activo</Badge>}
                  {transaction.category_name ? <Badge>{transaction.category_name}</Badge> : null}
                  {transaction.source_name ? <Badge tone="accent">{transaction.source_name}</Badge> : null}
                </div>
              </div>

              <dl className="grid gap-x-6 gap-y-2 text-sm sm:grid-cols-2">
                <div className="flex justify-between gap-3 sm:block">
                  <dt className="text-muted">Fecha</dt>
                  <dd className="font-medium">{formatLongDate(transaction.occurred_on)}</dd>
                </div>
                <div className="flex justify-between gap-3 sm:block">
                  <dt className="text-muted">Registrado</dt>
                  <dd className="font-medium">{formatDateTime(transaction.created_at, session.timezone)}</dd>
                </div>
                {transaction.fee_amount_minor > 0 ? (
                  <>
                    <div className="flex justify-between gap-3 sm:block">
                      <dt className="text-muted">Bruto</dt>
                      <dd className="font-medium">
                        <Money value={transaction.gross_amount_minor} />
                      </dd>
                    </div>
                    <div className="flex justify-between gap-3 sm:block">
                      <dt className="text-muted">Comisión</dt>
                      <dd className="font-medium">
                        <Money value={transaction.fee_amount_minor} />
                      </dd>
                    </div>
                  </>
                ) : null}
                {transaction.voided_at ? (
                  <div className="flex justify-between gap-3 sm:block">
                    <dt className="text-muted">Anulado el</dt>
                    <dd className="font-medium">{formatDateTime(transaction.voided_at, session.timezone)}</dd>
                  </div>
                ) : null}
              </dl>

              {transaction.notes ? <p className="whitespace-pre-wrap text-sm text-muted">{transaction.notes}</p> : null}
            </CardContent>
          </Card>

          <Section title="Cuentas">
            <Card>
              <CardContent>
                <ul className="divide-y divide-border">
                  {transaction.entries.map((entry) => (
                    <li key={`${entry.account_id}-${entry.amount_minor}`} className="flex items-center justify-between py-2 text-sm">
                      <span>{entry.account_name}</span>
                      <Money value={entry.amount_minor} colored className="font-medium" />
                    </li>
                  ))}
                </ul>
              </CardContent>
            </Card>
          </Section>

          {transaction.funding.length > 0 ? (
            <Section title="De qué dinero salió">
              <Card>
                <CardContent>
                  <ul className="divide-y divide-border">
                    {transaction.funding.map((line) => (
                      <li key={line.source_name} className="flex items-center justify-between py-2 text-sm">
                        <span>{line.source_name}</span>
                        <Money value={line.amount_minor} className="font-medium" />
                      </li>
                    ))}
                  </ul>
                </CardContent>
              </Card>
            </Section>
          ) : null}

          <Card>
            <CardContent>
              <AttachmentPanel
                entityType="FINANCE_TRANSACTION"
                entityId={transaction.id}
                attachments={attachments}
                returnPath={returnPath}
                canShare={false}
                title="Tickets y comprobantes (privados)"
              />
            </CardContent>
          </Card>
        </div>

        <aside className="space-y-4">
          {transaction.payment ? (
            <Card>
              <CardContent className="space-y-2">
                <p className="text-xs uppercase tracking-wide text-muted">Pago relacionado</p>
                <p className="text-sm">
                  Este movimiento es el reflejo contable de un {transaction.payment.kind === 'REFUND' ? 'reembolso' : 'pago'} de{' '}
                  <Money value={transaction.payment.amount_minor} className="font-medium" />. Se anula desde el pago.
                </p>
                <Button asChild size="sm" variant="secondary">
                  <Link href={`/pagos/${transaction.payment.id}`}>
                    <Receipt aria-hidden />
                    Ver el pago
                  </Link>
                </Button>
              </CardContent>
            </Card>
          ) : null}

          <Card>
            <CardContent className="space-y-2">
              <p className="text-xs uppercase tracking-wide text-muted">Historial</p>
              {transaction.audit.length === 0 ? (
                <p className="text-sm text-muted">Sin eventos registrados.</p>
              ) : (
                <ol className="space-y-2 text-sm">
                  {transaction.audit.map((event) => (
                    <li key={`${event.at}-${event.event}`} className="flex items-start justify-between gap-3">
                      <span>{EVENT_LABELS[event.event] ?? event.summary ?? event.event}</span>
                      <time className="shrink-0 text-xs text-faint" dateTime={event.at}>
                        {formatDateTime(event.at, session.timezone)}
                      </time>
                    </li>
                  ))}
                </ol>
              )}
            </CardContent>
          </Card>
        </aside>
      </div>
    </PageContainer>
  );
}
