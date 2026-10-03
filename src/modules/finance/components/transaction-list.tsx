import { ArrowLeftRight, Ban, Coins, Paperclip, PiggyBank, RotateCcw, Scale, TrendingUp } from 'lucide-react';
import { formatShortDate } from '@/shared/dates';
import { Badge, List, Money, Row } from '@/shared/ui';
import { TRANSACTION_TYPE_LABELS } from '../labels';
import type { TransactionRow } from '../queries';

const ICONS = {
  INCOME: TrendingUp,
  EXPENSE: Coins,
  TRANSFER: ArrowLeftRight,
  ADJUSTMENT: Scale,
  OPENING: PiggyBank,
  REFUND: RotateCcw,
  REVERSAL: Ban,
} as const;

const SIGNS = {
  INCOME: 1,
  OPENING: 1,
  EXPENSE: -1,
  REFUND: -1,
  TRANSFER: 0,
  ADJUSTMENT: 0,
  REVERSAL: 0,
} as const;

/** Every row opens the movement; voiding lives on the detail page, where it can explain itself. */
export function TransactionList({ transactions }: { transactions: TransactionRow[] }) {
  return (
    <List>
      {transactions.map((transaction) => {
        const Icon = ICONS[transaction.type];
        const sign = SIGNS[transaction.type];
        const label =
          transaction.description ??
          transaction.category_name ??
          transaction.source_name ??
          TRANSACTION_TYPE_LABELS[transaction.type];

        return (
          <Row
            key={transaction.id}
            href={`/finanzas/movimientos/${transaction.id}`}
            leading={<Icon aria-hidden />}
            title={
              <span className="flex items-center gap-2">
                {label}
                {transaction.status === 'VOIDED' ? <Badge>Anulado</Badge> : null}
                {transaction.has_attachments ? <Paperclip aria-hidden className="size-3.5 text-faint" /> : null}
              </span>
            }
            subtitle={[
              formatShortDate(transaction.occurred_on),
              transaction.category_name ?? transaction.source_name ?? TRANSACTION_TYPE_LABELS[transaction.type],
              transaction.account_names.join(' → '),
            ]
              .filter(Boolean)
              .join(' · ')}
            trailing={
              <div className={transaction.status === 'VOIDED' ? 'opacity-50 line-through' : undefined}>
                <Money
                  value={sign === 0 ? transaction.net_amount_minor : sign * transaction.net_amount_minor}
                  colored={sign !== 0}
                  signDisplay={sign === 0 ? 'never' : 'auto'}
                  className="text-sm font-semibold"
                />
                {transaction.fee_amount_minor > 0 ? (
                  <span className="block text-2xs text-muted">
                    comisión <Money value={transaction.fee_amount_minor} />
                  </span>
                ) : null}
              </div>
            }
          />
        );
      })}
    </List>
  );
}
