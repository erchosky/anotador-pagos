import type { NextRequest } from 'next/server';
import { NextResponse } from 'next/server';
import { getSession } from '@/shared/auth';
import { minorToMajor } from '@/shared/money';
import { dateOnlyOf, parseDateRange, todayInWorkspace } from '@/shared/dates';
import { PERIOD_STATUS_LABELS } from '@/shared/ui/status-badge';
import { transactionTypeLabel } from '@/modules/finance/labels';
import { getWorkbookData } from '@/modules/exports/queries';
import { buildCsv } from '@/modules/exports/workbook';
import { respondWithExport } from '@/modules/exports/respond';

const VIEWS = ['movimientos', 'pagos', 'semanas'] as const;
type View = (typeof VIEWS)[number];

// The UI is in Spanish, and so is anything it produces (PRODUCT_SPEC §9).
const STATUS_LABELS: Record<string, string> = PERIOD_STATUS_LABELS;

/** CSV of one view, for a spreadsheet or another tool (§115). */
export async function GET(request: NextRequest): Promise<Response> {
  const session = await getSession();
  if (!session) return NextResponse.json({ error: 'No autenticado.' }, { status: 401 });
  if (session.role !== 'OWNER') return NextResponse.json({ error: 'No autorizado.' }, { status: 403 });

  const requested = request.nextUrl.searchParams.get('vista');
  const view: View = (VIEWS as readonly string[]).includes(requested ?? '') ? (requested as View) : 'movimientos';

  const today = todayInWorkspace(new Date(), session.timezone);
  const parsed = parseDateRange(
    request.nextUrl.searchParams.get('desde'),
    request.nextUrl.searchParams.get('hasta'),
    { from: `${today.slice(0, 4)}-01-01`, to: today },
  );
  if (!parsed.ok) return NextResponse.json({ error: parsed.message }, { status: 400 });
  const { from, to } = parsed.range;

  return respondWithExport({
    session,
    kind: 'CSV',
    filename: `${view}-${from}-${to}.csv`,
    scope: { view, from, to },
    generate: async () => {
      const data = await getWorkbookData(session, from, to);

      if (view === 'pagos') {
        return buildCsv(
          ['Fecha', 'Precisión', 'Tipo', 'Importe', 'Asignado', 'Método', 'Cuenta', 'Referencia'],
          data.payments.map((row) => [
            // Only the month is known for some historical payments (0041): the
            // anchor day inside it is never exported as a fact.
            row.date_precision === 'MONTH'
              ? dateOnlyOf(row.paid_at, session.timezone).slice(0, 7)
              : dateOnlyOf(row.paid_at, session.timezone),
            row.date_precision === 'MONTH' ? 'mes' : 'día',
            row.kind === 'REFUND' ? 'Reembolso' : row.month_total ? 'Pago histórico (total del mes)' : 'Pago',
            minorToMajor(row.amount_minor),
            minorToMajor(row.allocated_minor),
            row.method,
            row.account,
            row.reference,
          ]),
        );
      }

      if (view === 'semanas') {
        return buildCsv(
          ['Desde', 'Hasta', 'Importe', 'Pagado', 'Pendiente', 'Estado'],
          data.weeks.map((row) => [
            row.starts_on,
            row.ends_on,
            minorToMajor(row.amount_due_minor),
            minorToMajor(row.allocated_minor),
            minorToMajor(Math.max(row.amount_due_minor - row.allocated_minor, 0)),
            STATUS_LABELS[row.status] ?? row.status,
          ]),
        );
      }

      return buildCsv(
        ['Fecha', 'Tipo', 'Descripción', 'Categoría', 'Fuente', 'Cuentas', 'Bruto', 'Comisión', 'Neto'],
        [...data.income, ...data.expenses]
          .sort((a, b) => a.occurred_on.localeCompare(b.occurred_on))
          .map((row) => [
            row.occurred_on,
            transactionTypeLabel(row.type),
            row.description,
            row.category,
            row.source,
            row.accounts,
            minorToMajor(row.gross_minor),
            minorToMajor(row.fee_minor),
            minorToMajor(row.net_minor),
          ]),
      );
    },
  });
}

export const runtime = 'nodejs';
