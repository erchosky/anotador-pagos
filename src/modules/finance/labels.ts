/**
 * The words for the ledger's enums, once. The movements list, the detail
 * page, the workbook, the CSV and the private PDF each used to carry a copy,
 * and two of them had drifted («Ajuste» here, «Conciliación» there).
 */
import type { TransactionRow } from './queries';

export type TransactionType = TransactionRow['type'];

export const TRANSACTION_TYPE_LABELS: Record<TransactionType, string> = {
  INCOME: 'Ingreso',
  EXPENSE: 'Gasto',
  TRANSFER: 'Transferencia',
  ADJUSTMENT: 'Conciliación',
  OPENING: 'Saldo inicial',
  REFUND: 'Reembolso',
  REVERSAL: 'Reversión',
};

export function transactionTypeLabel(type: string): string {
  return (TRANSACTION_TYPE_LABELS as Record<string, string>)[type] ?? type;
}

export type AccountType = 'PAYPAL' | 'BANK' | 'CASH' | 'OTHER';

export const ACCOUNT_TYPE_LABELS: Record<AccountType, string> = {
  PAYPAL: 'PayPal',
  BANK: 'Banco',
  CASH: 'Efectivo',
  OTHER: 'Otra',
};

export function accountTypeLabel(type: string): string {
  return (ACCOUNT_TYPE_LABELS as Record<string, string>)[type] ?? type;
}
