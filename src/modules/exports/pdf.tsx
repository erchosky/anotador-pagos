import 'server-only';

import {
  Document,
  Page,
  StyleSheet,
  Text,
  View,
  renderToBuffer,
} from '@react-pdf/renderer';
import { formatMoney } from '@/shared/money';
import { DAY_UNKNOWN_NOTE, formatMonthTitle, formatPaymentDate, formatShortDate, formatWeekRange, monthKeyOf } from '@/shared/dates';
import { PERIOD_STATUS_LABELS } from '@/shared/ui/status-badge';
import { transactionTypeLabel } from '@/modules/finance/labels';
import type { ProfessionalReportData, PrivateFinanceData } from './queries';

/**
 * PDFs are laid out declaratively and rendered without a browser: no Chromium
 * download, no cold-start memory spike on serverless (ADR-013, §222).
 */

const styles = StyleSheet.create({
  page: { padding: 40, fontSize: 10, color: '#1a1c1f', fontFamily: 'Helvetica' },
  header: { marginBottom: 24, borderBottomWidth: 1, borderBottomColor: '#dcdfe4', paddingBottom: 12 },
  title: { fontSize: 20, fontFamily: 'Helvetica-Bold', marginBottom: 2 },
  subtitle: { fontSize: 10, color: '#6b7280' },
  section: { marginBottom: 20 },
  sectionTitle: {
    fontSize: 9,
    fontFamily: 'Helvetica-Bold',
    letterSpacing: 0.8,
    color: '#6b7280',
    marginBottom: 8,
    textTransform: 'uppercase',
  },
  metrics: { flexDirection: 'row', gap: 24, marginBottom: 4 },
  metric: { flexGrow: 1 },
  metricLabel: { fontSize: 9, color: '#6b7280', marginBottom: 2 },
  metricValue: { fontSize: 16, fontFamily: 'Helvetica-Bold' },
  row: {
    flexDirection: 'row',
    borderBottomWidth: 0.5,
    borderBottomColor: '#e6e8ec',
    paddingVertical: 6,
  },
  headRow: { flexDirection: 'row', borderBottomWidth: 1, borderBottomColor: '#c9ced6', paddingBottom: 5 },
  cell: { flexGrow: 1, flexBasis: 0 },
  cellHead: { flexGrow: 1, flexBasis: 0, fontSize: 9, fontFamily: 'Helvetica-Bold', color: '#4b5563' },
  right: { textAlign: 'right' },
  muted: { color: '#6b7280' },
  footer: {
    position: 'absolute',
    bottom: 24,
    left: 40,
    right: 40,
    flexDirection: 'row',
    justifyContent: 'space-between',
    fontSize: 8,
    color: '#9ca3af',
  },
});

function Footer({ note }: { note: string }) {
  return (
    <View style={styles.footer} fixed>
      <Text>{note}</Text>
      <Text render={({ pageNumber, totalPages }) => `${pageNumber} / ${totalPages}`} />
    </View>
  );
}

const STATUS_LABELS: Record<string, string> = PERIOD_STATUS_LABELS;

export async function renderProfessionalReport(data: ProfessionalReportData): Promise<Buffer> {
  const label = formatMonthTitle(data.month);

  return renderToBuffer(
    <Document title={`Informe ${label}`} author={data.workspaceName} language="es">
      <Page size="A4" style={styles.page}>
        <View style={styles.header}>
          <Text style={styles.title}>{label}</Text>
          <Text style={styles.subtitle}>
            {data.agreementName}
            {data.clientName ? ` · ${data.clientName}` : ''}
          </Text>
        </View>

        <View style={styles.section}>
          <Text style={styles.sectionTitle}>Resumen del mes</Text>
          <View style={styles.metrics}>
            <View style={styles.metric}>
              <Text style={styles.metricLabel}>Generado</Text>
              <Text style={styles.metricValue}>{formatMoney(data.generatedMinor)}</Text>
            </View>
            <View style={styles.metric}>
              <Text style={styles.metricLabel}>Pagado</Text>
              <Text style={styles.metricValue}>{formatMoney(data.paidMinor)}</Text>
            </View>
            <View style={styles.metric}>
              <Text style={styles.metricLabel}>Pendiente</Text>
              <Text style={styles.metricValue}>{formatMoney(data.outstandingMinor)}</Text>
            </View>
          </View>
        </View>

        <View style={styles.section}>
          <Text style={styles.sectionTitle}>Cuotas</Text>
          <View style={styles.headRow}>
            <Text style={[styles.cellHead, { flexGrow: 1.4 }]}>Cuota</Text>
            <Text style={[styles.cellHead, { flexGrow: 2 }]}>Trabajo</Text>
            <Text style={[styles.cellHead, styles.right]}>Importe</Text>
            <Text style={[styles.cellHead, styles.right]}>Pagado</Text>
            <Text style={[styles.cellHead, styles.right]}>Estado</Text>
          </View>

          {data.weeks.map((week) => (
            <View key={week.starts_on} style={styles.row} wrap={false}>
              <Text style={[styles.cell, { flexGrow: 1.4 }]}>{formatWeekRange(week)}</Text>
              <Text style={[styles.cell, styles.muted, { flexGrow: 2 }]}>
                {week.title ?? (week.published_at ? 'Publicada' : 'Sin publicar')}
              </Text>
              <Text style={[styles.cell, styles.right]}>{formatMoney(week.amount_due_minor)}</Text>
              <Text style={[styles.cell, styles.right]}>{formatMoney(week.paid_minor)}</Text>
              <Text style={[styles.cell, styles.right]}>{STATUS_LABELS[week.status] ?? week.status}</Text>
            </View>
          ))}

          {data.weeks.length === 0 ? (
            <Text style={[styles.muted, { paddingTop: 8 }]}>No hay cuotas facturables en este mes.</Text>
          ) : null}
        </View>

        <View style={styles.section}>
          <Text style={styles.sectionTitle}>Pagos recibidos en el mes</Text>
          <View style={styles.headRow}>
            <Text style={styles.cellHead}>Fecha</Text>
            <Text style={styles.cellHead}>Método</Text>
            <Text style={styles.cellHead}>Tipo</Text>
            <Text style={[styles.cellHead, styles.right]}>Importe</Text>
          </View>

          {data.payments.map((payment, index) => (
            <View key={`${payment.paid_at}-${index}`} style={styles.row} wrap={false}>
              <Text style={styles.cell}>
                {formatPaymentDate(payment, data.timezone, 'short')}
                {payment.date_precision === 'MONTH' ? ` (${DAY_UNKNOWN_NOTE.toLowerCase()})` : ''}
              </Text>
              <Text style={styles.cell}>{payment.method ?? '—'}</Text>
              <Text style={styles.cell}>{payment.kind === 'REFUND' ? 'Devolución' : payment.month_total ? 'Total del mes' : 'Pago'}</Text>
              <Text style={[styles.cell, styles.right]}>{formatMoney(payment.amount_minor)}</Text>
            </View>
          ))}

          {data.payments.length === 0 ? (
            <Text style={[styles.muted, { paddingTop: 8 }]}>No se registraron pagos en este mes.</Text>
          ) : null}
        </View>

        <Footer note={`${data.workspaceName} · generado el ${formatShortDate(new Date().toISOString().slice(0, 10))}`} />
      </Page>
    </Document>,
  );
}

export async function renderPrivateFinanceReport(data: PrivateFinanceData, workspaceName: string): Promise<Buffer> {
  const label = formatMonthTitle(data.month);
  const summary = data.summary;

  return renderToBuffer(
    <Document title={`Finanzas ${label}`} author={workspaceName} language="es">
      <Page size="A4" style={styles.page}>
        <View style={styles.header}>
          <Text style={styles.title}>Finanzas · {label}</Text>
          <Text style={styles.subtitle}>Documento privado. No compartir.</Text>
        </View>

        <View style={styles.section}>
          <Text style={styles.sectionTitle}>Resumen</Text>
          <View style={styles.metrics}>
            <View style={styles.metric}>
              <Text style={styles.metricLabel}>Ingresos</Text>
              <Text style={styles.metricValue}>{formatMoney(Number(summary.income_minor))}</Text>
            </View>
            <View style={styles.metric}>
              <Text style={styles.metricLabel}>Gastos</Text>
              <Text style={styles.metricValue}>{formatMoney(Number(summary.expenses_minor))}</Text>
            </View>
            <View style={styles.metric}>
              <Text style={styles.metricLabel}>Neto</Text>
              <Text style={styles.metricValue}>{formatMoney(Number(summary.net_minor))}</Text>
            </View>
          </View>
        </View>

        <View style={styles.section}>
          <Text style={styles.sectionTitle}>Saldos por cuenta</Text>
          {data.accounts.map((account) => (
            <View key={account.name} style={styles.row} wrap={false}>
              <Text style={styles.cell}>{account.name}</Text>
              <Text style={[styles.cell, styles.right]}>{formatMoney(account.balance_minor)}</Text>
            </View>
          ))}
        </View>

        <View style={styles.section}>
          <Text style={styles.sectionTitle}>Movimientos</Text>
          <View style={styles.headRow}>
            <Text style={styles.cellHead}>Fecha</Text>
            <Text style={styles.cellHead}>Tipo</Text>
            <Text style={[styles.cellHead, { flexGrow: 2 }]}>Descripción</Text>
            <Text style={styles.cellHead}>Categoría / fuente</Text>
            <Text style={[styles.cellHead, styles.right]}>Neto</Text>
          </View>

          {data.transactions.map((transaction, index) => (
            <View key={`${transaction.occurred_on}-${index}`} style={styles.row} wrap={false}>
              <Text style={styles.cell}>{formatShortDate(transaction.occurred_on)}</Text>
              <Text style={styles.cell}>{transactionTypeLabel(transaction.type)}</Text>
              <Text style={[styles.cell, { flexGrow: 2 }]}>{transaction.description ?? '—'}</Text>
              <Text style={[styles.cell, styles.muted]}>
                {transaction.category ?? transaction.source ?? '—'}
              </Text>
              <Text style={[styles.cell, styles.right]}>{formatMoney(transaction.net_minor)}</Text>
            </View>
          ))}

          {data.transactions.length === 0 ? (
            <Text style={[styles.muted, { paddingTop: 8 }]}>Sin movimientos en este mes.</Text>
          ) : null}
        </View>

        <Footer note={`Privado · ${monthKeyOf(`${data.month}-01`)}`} />
      </Page>
    </Document>,
  );
}
