import 'server-only';

import { Document, Image, Page, StyleSheet, Text, View, renderToBuffer } from '@react-pdf/renderer';
import { formatMoney } from '@/shared/money';
import { formatDateTime, formatPaymentDate, formatWeekRange } from '@/shared/dates';
import type { PaymentDossier } from './dossier';

/**
 * «Expediente de pago»: the payment, its weeks, its receipts, every signed
 * confirmation (with the drawing and the hash of the drawing), refunds,
 * voids, reallocations, and the timeline — laid out declaratively and
 * rendered without a browser (ADR-013). One document per request; the
 * signature images are capped in size and number by the loader.
 */

const styles = StyleSheet.create({
  page: { padding: 40, fontSize: 10, color: '#1a1c1f', fontFamily: 'Helvetica' },
  header: { marginBottom: 18, borderBottomWidth: 1, borderBottomColor: '#dcdfe4', paddingBottom: 10 },
  title: { fontSize: 18, fontFamily: 'Helvetica-Bold', marginBottom: 2 },
  subtitle: { fontSize: 9, color: '#6b7280' },
  section: { marginBottom: 16 },
  sectionTitle: { fontSize: 9, fontFamily: 'Helvetica-Bold', letterSpacing: 0.8, color: '#6b7280', marginBottom: 6, textTransform: 'uppercase' },
  kv: { flexDirection: 'row', paddingVertical: 3 },
  key: { width: 130, color: '#6b7280' },
  value: { flexGrow: 1 },
  hero: { fontSize: 22, fontFamily: 'Helvetica-Bold', marginBottom: 6 },
  row: { flexDirection: 'row', borderBottomWidth: 0.5, borderBottomColor: '#e6e8ec', paddingVertical: 5 },
  headRow: { flexDirection: 'row', borderBottomWidth: 1, borderBottomColor: '#c9ced6', paddingBottom: 4 },
  cell: { flexGrow: 1, flexBasis: 0 },
  cellHead: { flexGrow: 1, flexBasis: 0, fontSize: 9, fontFamily: 'Helvetica-Bold', color: '#4b5563' },
  right: { textAlign: 'right' },
  muted: { color: '#6b7280' },
  mono: { fontFamily: 'Courier', fontSize: 8 },
  box: { borderWidth: 0.5, borderColor: '#c9ced6', borderRadius: 3, padding: 10, marginBottom: 10 },
  statement: { fontSize: 9, lineHeight: 1.4, marginTop: 4, marginBottom: 6 },
  signature: { width: 220, height: 90, objectFit: 'contain', borderWidth: 0.5, borderColor: '#e6e8ec', backgroundColor: '#ffffff' },
  notice: { fontSize: 8, color: '#6b7280', lineHeight: 1.4, borderTopWidth: 0.5, borderTopColor: '#dcdfe4', paddingTop: 8, marginTop: 12 },
  footer: { position: 'absolute', bottom: 24, left: 40, right: 40, flexDirection: 'row', justifyContent: 'space-between', fontSize: 8, color: '#9ca3af' },
});

const STATUS: Record<string, string> = { RECORDED: 'Registrado', VOIDED: 'Anulado' };

const EVENTS: Record<string, string> = {
  'payment.created': 'Pago registrado',
  'payment.imported': 'Pago histórico importado',
  'payment.precision_set': 'Precisión de la fecha ajustada',
  'payment.proposed': 'Pago propuesto al cliente',
  'payment.proposal_rejected': 'El cliente no confirmó la propuesta',
  'payment.proposal_cancelled': 'Propuesta retirada',
  'payment.reallocated': 'Reparto entre cuotas cambiado',
  'payment.refunded': 'Reembolso',
  'payment.voided': 'Pago anulado',
  'refund.voided': 'Reembolso anulado',
  'payment_confirmation.requested': 'Confirmación solicitada',
  'payment_confirmation.confirmed': 'Confirmado por el cliente',
  'payment_confirmation.revoked': 'Solicitud de confirmación revocada',
  'payment_confirmation.link_requested': 'El cliente pidió un enlace nuevo',
  'attachment.linked': 'Archivo adjuntado',
  'attachment.shared': 'Comprobante compartido',
  'attachment.unshared': 'Comprobante dejado de compartir',
  'attachment.unlinked': 'Archivo quitado',
};

function Row({ label, value }: { label: string; value: string }) {
  return (
    <View style={styles.kv}>
      <Text style={styles.key}>{label}</Text>
      <Text style={styles.value}>{value}</Text>
    </View>
  );
}

export async function renderPaymentDossier(data: PaymentDossier, timezone: string): Promise<Buffer> {
  const { payment } = data;
  const shortId = payment.id.slice(0, 8).toUpperCase();
  const when = formatPaymentDate({ paid_at: payment.paid_at, date_precision: payment.date_precision }, timezone);

  return renderToBuffer(
    <Document title={`Expediente de pago ${shortId}`} author={data.workspace_name} language="es">
      <Page size="A4" style={styles.page}>
        <View style={styles.header}>
          <Text style={styles.title}>Expediente de pago</Text>
          <Text style={styles.subtitle}>
            {data.agreement_name}
            {data.client_name ? ` · ${data.client_name}` : ''} · generado el {formatDateTime(data.generated_at, timezone)}
          </Text>
        </View>

        <View style={styles.section}>
          <Text style={styles.hero}>{formatMoney(payment.amount_minor + payment.extra_minor)}</Text>
          {payment.extra_minor > 0 ? <Row label="Importe acordado" value={formatMoney(payment.amount_minor)} /> : null}
          {payment.extra_minor > 0 ? <Row label="Extra voluntario" value={`${formatMoney(payment.extra_minor)} · añadido por el cliente al firmar; no cubre ninguna cuota`} /> : null}
          <Row label="Identificador" value={payment.id} />
          <Row label="Estado" value={`${STATUS[payment.status] ?? payment.status}${payment.void_reason ? ` · ${payment.void_reason}` : ''}`} />
          <Row label="Fecha" value={when} />
          <Row label="Método" value={payment.method ?? '—'} />
          {payment.account ? <Row label="Cuenta" value={payment.account} /> : null}
          {payment.reference ? <Row label="Referencia" value={payment.reference} /> : null}
          <Row label="Asignado a cuotas" value={formatMoney(payment.allocated_minor)} />
          <Row label="Reembolsado" value={payment.extra_refunded_minor > 0 ? `${formatMoney(payment.refunded_minor + payment.extra_refunded_minor)} (de ellos, ${formatMoney(payment.extra_refunded_minor)} de extra)` : formatMoney(payment.refunded_minor)} />
          <Row label="Sin asignar" value={formatMoney(payment.unallocated_minor)} />
          {payment.historical ? <Row label="Nota" value="Pago anterior a esta instalación, importado como histórico." /> : null}
        </View>

        <View style={styles.section}>
          <Text style={styles.sectionTitle}>Cuotas cubiertas</Text>
          {data.weeks.length === 0 ? (
            <Text style={styles.muted}>Este pago no está asignado a ninguna cuota.</Text>
          ) : (
            <>
              <View style={styles.headRow}>
                <Text style={[styles.cellHead, { flexGrow: 2 }]}>Cuota</Text>
                <Text style={[styles.cellHead, styles.right]}>Importe de la cuota</Text>
                <Text style={[styles.cellHead, styles.right]}>Asignado</Text>
              </View>
              {data.weeks.map((week) => (
                <View key={`${week.starts_on}`} style={styles.row} wrap={false}>
                  <Text style={[styles.cell, { flexGrow: 2 }]}>{formatWeekRange(week)}</Text>
                  <Text style={[styles.cell, styles.right]}>{formatMoney(week.amount_due_minor)}</Text>
                  <Text style={[styles.cell, styles.right]}>{formatMoney(week.amount_minor)}</Text>
                </View>
              ))}
            </>
          )}
        </View>

        <View style={styles.section}>
          <Text style={styles.sectionTitle}>Recibos y comprobantes</Text>
          {data.receipts.length === 0 ? (
            <Text style={styles.muted}>Sin archivos adjuntos.</Text>
          ) : (
            data.receipts.map((receipt, index) => (
              <View key={index} style={styles.row} wrap={false}>
                <Text style={[styles.cell, { flexGrow: 2 }]}>
                  {receipt.filename}
                  {receipt.uploaded_by_client ? ' (aportado por el cliente)' : ''}
                </Text>
                <Text style={[styles.cell, styles.muted]}>{receipt.mime_type} · {Math.round(receipt.size_bytes / 1024)} KB</Text>
                {receipt.sha256 ? <Text style={[styles.cell, styles.mono, { flexGrow: 3 }]}>sha256 {receipt.sha256}</Text> : null}
              </View>
            ))
          )}
        </View>

        <View style={styles.section}>
          <Text style={styles.sectionTitle}>Confirmaciones firmadas</Text>
          {data.confirmations.length > 0 ? (
            <Text style={[styles.muted, { marginBottom: 6 }]}>
              {data.confirmations.length === 1 ? 'Una confirmación' : `${data.confirmations.length} confirmaciones`}
              {data.embedded_signatures.shown < data.embedded_signatures.total
                ? ` · se incluyen ${data.embedded_signatures.shown} de ${data.embedded_signatures.total} imágenes de firma; las ${data.embedded_signatures.total - data.embedded_signatures.shown} restantes constan por su huella SHA-256`
                : ' · todas con su imagen de firma'}
            </Text>
          ) : null}
          {data.confirmations.length === 0 ? (
            <Text style={styles.muted}>Este pago no tiene ninguna confirmación firmada.</Text>
          ) : (
            data.confirmations.map((confirmation) => (
              <View key={confirmation.confirmation_id} style={styles.box} wrap={false}>
                <Row label="Confirmado por" value={confirmation.client_name} />
                <Row label="Fecha y hora" value={formatDateTime(confirmation.confirmed_at, timezone)} />
                <Row label="Versión del texto" value={confirmation.statement_version} />
                {confirmation.superseded ? (
                  <Row label="Nota" value="Firmada para un reparto anterior; el reparto cambió después (queda como historia)." />
                ) : null}
                {confirmation.request_revoked_at ? <Row label="Solicitud" value={`revocada el ${formatDateTime(confirmation.request_revoked_at, timezone)}`} /> : null}
                <Text style={styles.statement}>«{confirmation.statement_text}»</Text>
                {confirmation.lines.length > 0 ? (
                  <View style={{ marginBottom: 6 }}>
                    {confirmation.lines.map((line) => (
                      <Text key={line.starts_on} style={styles.muted}>
                        {formatWeekRange(line)} · {formatMoney(line.amount_minor)} de {formatMoney(line.amount_due_minor)}
                      </Text>
                    ))}
                  </View>
                ) : null}
                {confirmation.signature ? (
                  // eslint-disable-next-line jsx-a11y/alt-text -- react-pdf's Image has no alt prop
                  <Image style={styles.signature} src={{ data: confirmation.signature, format: 'png' }} />
                ) : (
                  <Text style={styles.muted}>
                    {confirmation.signature_omitted === 'over_budget'
                      ? `Imagen de la firma no incluida: este expediente incluye como máximo ${data.embedded_signatures.shown} imágenes. La firma existe y consta por su huella.`
                      : confirmation.signature_omitted === 'not_png'
                        ? 'Imagen de la firma no incluida: no es un PNG. Consta por su huella.'
                        : 'Imagen de la firma no disponible en este momento. Consta por su huella.'}
                  </Text>
                )}
                <Text style={[styles.mono, { marginTop: 4 }]}>
                  firma sha256 {confirmation.signature_sha256 ?? '—'} · {confirmation.signature_size_bytes} bytes · {confirmation.signature_mime_type}
                </Text>
              </View>
            ))
          )}
        </View>

        {data.refunds.length > 0 ? (
          <View style={styles.section}>
            <Text style={styles.sectionTitle}>Reembolsos</Text>
            {data.refunds.map((refund) => (
              <View key={refund.id} style={styles.row} wrap={false}>
                <Text style={styles.cell}>{formatDateTime(refund.at, timezone)}</Text>
                <Text style={[styles.cell, styles.right]}>{formatMoney(refund.amount_minor + refund.extra_minor)}</Text>
                <Text style={[styles.cell, styles.muted]}>
                  {[refund.extra_minor > 0 ? `de ellos, ${formatMoney(refund.extra_minor)} de extra` : null, refund.status === 'VOIDED' ? 'Anulado' : refund.notes].filter(Boolean).join(' · ')}
                </Text>
              </View>
            ))}
          </View>
        ) : null}

        <View style={styles.section}>
          <Text style={styles.sectionTitle}>Cronología</Text>
          {data.timeline.length === 0 ? (
            <Text style={styles.muted}>Sin eventos.</Text>
          ) : (
            data.timeline.map((item, index) => (
              <View key={index} style={styles.row} wrap={false}>
                <Text style={[styles.cell, { flexGrow: 1.2 }]}>{formatDateTime(item.at, timezone)}</Text>
                <Text style={[styles.cell, { flexGrow: 2 }]}>{EVENTS[item.event] ?? item.event}</Text>
                <Text style={[styles.cell, styles.muted, { flexGrow: 3 }]}>{item.summary ?? ''}</Text>
              </View>
            ))
          )}
        </View>

        <Text style={styles.notice}>
          Este expediente reproduce lo que Anotador Pagos registró sobre este pago: las cifras, las cuotas, los archivos, y las
          confirmaciones que el cliente firmó dentro de la aplicación, con la huella (SHA-256) de cada firma dibujada. No constituye
          una firma electrónica cualificada ni una certificación legal; es el registro de la aplicación, tal como está en su base
          de datos en la fecha de generación.
        </Text>

        <View style={styles.footer} fixed>
          <Text>
            {data.workspace_name} · expediente {shortId}
          </Text>
          <Text render={({ pageNumber, totalPages }) => `${pageNumber} / ${totalPages}`} />
        </View>
      </Page>
    </Document>,
  );
}
