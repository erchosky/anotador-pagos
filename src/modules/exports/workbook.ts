import 'server-only';

import { buildCsvText } from './csv';

import ExcelJS from 'exceljs';
import { minorToMajor } from '@/shared/money';
import { formatMonthTitle, formatPaymentDate, monthKeyOf } from '@/shared/dates';
import { PERIOD_STATUS_LABELS } from '@/shared/ui/status-badge';
import { accountTypeLabel } from '@/modules/finance/labels';
import type { WorkbookData } from './queries';

/**
 * A real workbook, not a CSV with an .xlsx extension: frozen headers, filters,
 * column widths, real dates and money as numbers with a Spanish currency format
 * so the cells can be summed (§114).
 */

const MONEY_FORMAT = '#,##0.00\\ "€"';
const DATE_FORMAT = 'dd/mm/yyyy';

interface ColumnSpec {
  header: string;
  key: string;
  width: number;
  format?: 'money' | 'date';
}

function addSheet(workbook: ExcelJS.Workbook, name: string, columns: ColumnSpec[], rows: Record<string, unknown>[]) {
  const sheet = workbook.addWorksheet(name, {
    views: [{ state: 'frozen', ySplit: 1 }],
  });

  sheet.columns = columns.map((column) => ({ header: column.header, key: column.key, width: column.width }));

  const headerRow = sheet.getRow(1);
  headerRow.font = { bold: true, color: { argb: 'FF1F2933' } };
  headerRow.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFEDF0F5' } };
  headerRow.alignment = { vertical: 'middle' };
  headerRow.height = 20;

  for (const row of rows) {
    sheet.addRow(row);
  }

  columns.forEach((column, index) => {
    if (!column.format) return;
    const excelColumn = sheet.getColumn(index + 1);
    excelColumn.numFmt = column.format === 'money' ? MONEY_FORMAT : DATE_FORMAT;
    if (column.format === 'money') excelColumn.alignment = { horizontal: 'right' };
  });

  if (rows.length > 0) {
    sheet.autoFilter = {
      from: { row: 1, column: 1 },
      to: { row: 1, column: columns.length },
    };
  }

  return sheet;
}

const STATUS_LABELS: Record<string, string> = PERIOD_STATUS_LABELS;

export async function buildWorkbook(data: WorkbookData, workspaceName: string, timezone: string): Promise<Buffer> {
  const workbook = new ExcelJS.Workbook();
  workbook.creator = workspaceName;
  workbook.created = new Date();

  addSheet(
    workbook,
    'Resumen',
    [
      { header: 'Mes', key: 'month', width: 14 },
      { header: 'Concepto', key: 'label', width: 18 },
      { header: 'Importe', key: 'value', width: 16, format: 'money' },
    ],
    data.summary.map((row) => ({
      month: formatMonthTitle(monthKeyOf(row.month)),
      label: row.label,
      value: minorToMajor(row.value),
    })),
  );

  const movementColumns: ColumnSpec[] = [
    { header: 'Fecha', key: 'date', width: 12, format: 'date' },
    { header: 'Descripción', key: 'description', width: 34 },
    { header: 'Categoría', key: 'category', width: 18 },
    { header: 'Fuente', key: 'source', width: 18 },
    { header: 'Cuentas', key: 'accounts', width: 22 },
    { header: 'Bruto', key: 'gross', width: 14, format: 'money' },
    { header: 'Comisión', key: 'fee', width: 14, format: 'money' },
    { header: 'Neto', key: 'net', width: 14, format: 'money' },
  ];

  const toMovementRow = (row: WorkbookData['income'][number]) => ({
    date: new Date(`${row.occurred_on}T12:00:00Z`),
    description: row.description ?? '',
    category: row.category ?? '',
    source: row.source ?? '',
    accounts: row.accounts,
    gross: minorToMajor(row.gross_minor),
    fee: minorToMajor(row.fee_minor),
    net: minorToMajor(row.net_minor),
  });

  addSheet(workbook, 'Ingresos', movementColumns, data.income.map(toMovementRow));
  addSheet(workbook, 'Gastos', movementColumns, data.expenses.map(toMovementRow));

  addSheet(
    workbook,
    'Pagos',
    [
      { header: 'Fecha', key: 'date', width: 12, format: 'date' },
      { header: 'Precisión', key: 'precision', width: 12 },
      { header: 'Tipo', key: 'kind', width: 24 },
      { header: 'Importe', key: 'amount', width: 14, format: 'money' },
      { header: 'Asignado', key: 'allocated', width: 14, format: 'money' },
      { header: 'Método', key: 'method', width: 18 },
      { header: 'Cuenta', key: 'account', width: 18 },
      { header: 'Referencia', key: 'reference', width: 20 },
    ],
    data.payments.map((row) => ({
      // A month-only date is written as text ("jul 2026"), never as the anchor day.
      date: row.date_precision === 'MONTH' ? formatPaymentDate(row, timezone, 'short') : new Date(row.paid_at),
      precision: row.date_precision === 'MONTH' ? 'mes' : 'día',
      kind: row.kind === 'REFUND' ? 'Reembolso' : row.month_total ? 'Pago histórico (total del mes)' : 'Pago',
      amount: minorToMajor(row.amount_minor),
      allocated: minorToMajor(row.allocated_minor),
      method: row.method ?? '',
      account: row.account ?? '',
      reference: row.reference ?? '',
    })),
  );

  addSheet(
    workbook,
    'Cuotas',
    [
      { header: 'Desde', key: 'from', width: 12, format: 'date' },
      { header: 'Hasta', key: 'to', width: 12, format: 'date' },
      { header: 'Mes', key: 'month', width: 16 },
      { header: 'Importe', key: 'due', width: 14, format: 'money' },
      { header: 'Pagado', key: 'allocated', width: 14, format: 'money' },
      { header: 'Pendiente', key: 'outstanding', width: 14, format: 'money' },
      { header: 'Estado', key: 'status', width: 14 },
    ],
    data.weeks.map((row) => ({
      from: new Date(`${row.starts_on}T12:00:00Z`),
      to: new Date(`${row.ends_on}T12:00:00Z`),
      month: formatMonthTitle(monthKeyOf(row.month_key)),
      due: minorToMajor(row.amount_due_minor),
      allocated: minorToMajor(row.allocated_minor),
      outstanding: minorToMajor(Math.max(row.amount_due_minor - row.allocated_minor, 0)),
      status: STATUS_LABELS[row.status] ?? row.status,
    })),
  );

  addSheet(
    workbook,
    'Cuentas',
    [
      { header: 'Cuenta', key: 'name', width: 24 },
      { header: 'Tipo', key: 'type', width: 16 },
      { header: 'Saldo', key: 'balance', width: 16, format: 'money' },
    ],
    data.accounts.map((row) => ({
      name: row.name,
      type: accountTypeLabel(row.type),
      balance: minorToMajor(row.balance_minor),
    })),
  );

  addSheet(
    workbook,
    'Categorías',
    [
      { header: 'Categoría', key: 'name', width: 24 },
      { header: 'Gastado', key: 'amount', width: 16, format: 'money' },
      { header: 'Movimientos', key: 'count', width: 14 },
    ],
    data.categories.map((row) => ({
      name: row.name,
      amount: minorToMajor(row.amount_minor),
      count: row.transaction_count,
    })),
  );

  addSheet(
    workbook,
    'Asignaciones',
    [
      { header: 'Fecha del pago', key: 'date', width: 16, format: 'date' },
      { header: 'Cuota desde', key: 'from', width: 14, format: 'date' },
      { header: 'Cuota hasta', key: 'to', width: 14, format: 'date' },
      { header: 'Importe', key: 'amount', width: 14, format: 'money' },
      { header: 'Tipo', key: 'kind', width: 14 },
    ],
    data.allocations.map((row) => ({
      date: new Date(row.paid_at),
      from: new Date(`${row.starts_on}T12:00:00Z`),
      to: new Date(`${row.ends_on}T12:00:00Z`),
      amount: minorToMajor(row.amount_minor),
      kind: row.kind === 'REVERSAL' ? 'Reversión' : 'Asignación',
    })),
  );

  const buffer = await workbook.xlsx.writeBuffer();
  return Buffer.from(buffer);
}

/**
 * CSV for Excel in Spanish: semicolon separator and a BOM, otherwise accents
 * break and every row lands in one column (§115).
 */
export { csvCell } from './csv';

export function buildCsv(headers: string[], rows: Array<Array<string | number | null | undefined>>): Buffer {
  return Buffer.from(buildCsvText(headers, rows), 'utf8');
}
