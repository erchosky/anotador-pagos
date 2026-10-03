'use client';

import { useActionState, useEffect, useRef, useState } from 'react';
import { useFormStatus } from 'react-dom';
import { useRouter } from 'next/navigation';
import { CalendarX2, Send } from 'lucide-react';
import { toast } from 'sonner';
import { formatWeekRange } from '@/shared/dates';
import { formatMoney } from '@/shared/money';
import { Button, Card, CardContent, DateInWords, Field, Input, Money, MoneyInput, RangeShortcuts, StickyActionBar, Textarea } from '@/shared/ui';
import type { AppRoute } from '@/shared/ui/routes';
import { previewDayCancellation, requestDayCancellationAction, type DayCancellationPlanLine, type DayCancellationPreview } from '../actions';
import { DAY_CANCELLATION_EXPIRY_DAYS } from '../status';

function Submit({ ready, totalMinor }: { ready: boolean; totalMinor: number }) {
  const { pending } = useFormStatus();
  return (
    <Button type="submit" size="lg" block disabled={pending || !ready} data-testid="day-cancellation-submit">
      <Send aria-hidden />
      {pending ? 'Enviando…' : `Pedir la firma · ${formatMoney(totalMinor)} sin cobrar`}
    </Button>
  );
}

function daysLabel(line: DayCancellationPlanLine): string {
  const days = line.days === 1 ? '1 día' : `${line.days} días`;
  return `${days} de ${line.period_days}`;
}

/**
 * Days not charged: pick the days, check what comes off each installment,
 * write why, and send it to the CLIENT to sign.
 *
 * The database splits the days between the installments they touch and
 * suggests the proportional part of each; the OWNER can write any other
 * amount up to what the installment still owes. Nothing changes until the
 * CLIENT signs.
 */
export function DayCancellationForm({
  agreementId,
  clientName,
  initialFrom,
  initialTo,
  today,
}: {
  agreementId: string;
  clientName: string | null;
  initialFrom: string;
  initialTo: string;
  today: string;
}) {
  const router = useRouter();
  const [state, submit] = useActionState(requestDayCancellationAction, { status: 'idle' as const });
  const [from, setFrom] = useState(initialFrom);
  const [to, setTo] = useState(initialTo);
  const [result, setResult] = useState<{ key: string; preview: DayCancellationPreview } | null>(null);
  const [amounts, setAmounts] = useState<Record<string, number | null>>({});
  const [reason, setReason] = useState('');
  const latest = useRef(0);

  const key = `${from}|${to}`;
  const rangeError = from && to && from > to ? 'El último día no puede ser anterior al primero.' : null;
  const asking = Boolean(from && to && !rangeError);
  const current = asking && result?.key === key ? result.preview : null;
  const loading = asking && current === null;
  const lines = current?.ok ? current.lines : [];
  const planError = rangeError ?? (current && !current.ok ? current.message : null);

  // The split follows the dates. Only the newest answer is kept: typing a
  // date fires several requests and they may come back out of order.
  useEffect(() => {
    if (!asking) return;
    const ticket = ++latest.current;
    const timer = setTimeout(() => {
      void previewDayCancellation(agreementId, from, to).then((preview) => {
        if (ticket !== latest.current) return;
        setResult({ key: `${from}|${to}`, preview });
        if (preview.ok) {
          setAmounts(Object.fromEntries(preview.lines.map((line) => [line.billing_period_id, line.suggested_minor])));
        }
      });
    }, 250);
    return () => clearTimeout(timer);
  }, [agreementId, from, to, asking]);

  useEffect(() => {
    if (state.status === 'success') {
      toast.success('Enviado para firmar');
      router.push(`/dias-cancelados/${state.data.cancellation_id}` as AppRoute);
    }
    if (state.status === 'error') toast.error(state.message);
  }, [state, router]);

  const invalid = lines.some((line) => {
    const value = amounts[line.billing_period_id];
    return value === null || value === undefined || value < 0 || value > line.available_minor;
  });
  const totalMinor = lines.reduce((sum, line) => sum + (amounts[line.billing_period_id] ?? 0), 0);
  const ready = !loading && lines.length > 0 && !invalid && totalMinor > 0 && reason.trim().length > 0;

  return (
    <form
      action={(formData) => {
        formData.set(
          'lines',
          JSON.stringify(lines.map((line) => ({ billing_period_id: line.billing_period_id, amount_minor: amounts[line.billing_period_id] ?? 0 }))),
        );
        submit(formData);
      }}
      className="space-y-4 pb-action-bar desk:pb-0"
    >
      <input type="hidden" name="agreementId" value={agreementId} />

      <Card>
        <CardContent className="space-y-3">
          <div className="grid grid-cols-2 gap-3">
            <Field label="Desde" required>
              {(props) => (
                <div className="space-y-1">
                  <Input {...props} name="startsOn" type="date" value={from} onChange={(event) => setFrom(event.target.value)} required />
                  <DateInWords value={from} />
                </div>
              )}
            </Field>
            <Field label="Hasta" required error={state.status === 'error' ? state.fieldErrors?.endsOn : undefined}>
              {(props) => (
                <div className="space-y-1">
                  <Input {...props} name="endsOn" type="date" value={to} min={from || undefined} onChange={(event) => setTo(event.target.value)} required />
                  <DateInWords value={to} />
                </div>
              )}
            </Field>
          </div>
          <RangeShortcuts
            today={today}
            value={{ from, to }}
            onPick={(range) => {
              setFrom(range.from);
              setTo(range.to);
            }}
          />
          <p className="text-xs text-muted">
            Días que no se cobran, aunque caigan en dos cuotas distintas. Solo de meses que ya han empezado: para más
            adelante, usa una pausa del acuerdo.
          </p>
        </CardContent>
      </Card>

      {planError ? (
        <p role="alert" className="rounded-sm bg-warning-soft px-3 py-2 text-sm text-warning">
          {planError}
        </p>
      ) : null}

      {lines.length > 0 ? (
        <Card>
          <CardContent className="space-y-3" data-testid="day-cancellation-lines">
            <div>
              <p className="text-sm font-semibold">Qué se descuenta de cada cuota</p>
              <p className="text-xs text-muted">
                Te proponemos la parte proporcional de esos días. Puedes escribir otro importe.
              </p>
            </div>
            {lines.map((line) => {
              const value = amounts[line.billing_period_id] ?? null;
              const tooMuch = value !== null && value > line.available_minor;
              return (
                <div key={line.billing_period_id} className="space-y-1 border-t border-border pt-3 first:border-t-0 first:pt-0">
                  <div className="flex items-baseline justify-between gap-3">
                    <p className="text-sm font-medium">Cuota {formatWeekRange(line)}</p>
                    <p className="text-xs text-muted">
                      {daysLabel(line)} · debe <Money value={line.amount_due_minor} />
                    </p>
                  </div>
                  <MoneyInput
                    aria-label={`Importe a descontar de la cuota ${formatWeekRange(line)}`}
                    value={value}
                    onValueChange={(next) => setAmounts((current) => ({ ...current, [line.billing_period_id]: next }))}
                  />
                  {tooMuch ? (
                    <p className="text-xs text-danger">Como mucho {formatMoney(line.available_minor)} en esta cuota.</p>
                  ) : line.historical_minor > 0 ? (
                    <p className="text-xs text-muted">
                      {formatMoney(line.historical_minor)} de esta cuota se pagaron con el histórico y no se pueden mover.
                    </p>
                  ) : line.allocated_minor > line.amount_due_minor - (value ?? 0) && (value ?? 0) > 0 ? (
                    <p className="text-xs text-muted">
                      Ya está pagada: lo que sobre pasará a la siguiente cuota pendiente cuando {clientName ?? 'el cliente'} firme.
                    </p>
                  ) : null}
                </div>
              );
            })}
            <div className="flex items-baseline justify-between border-t border-border pt-3">
              <p className="text-sm font-semibold">Total sin cobrar</p>
              <Money value={totalMinor} className="text-base font-semibold" />
            </div>
          </CardContent>
        </Card>
      ) : null}

      <Card>
        <CardContent className="space-y-3">
          <Field label="Motivo" required hint={`Lo verá ${clientName ?? 'el cliente'} en el ticket que firma.`} error={state.status === 'error' ? state.fieldErrors?.reason : undefined}>
            {(props) => (
              <Textarea
                {...props}
                name="reason"
                rows={2}
                maxLength={280}
                placeholder="Estaba malo, de viaje…"
                value={reason}
                onChange={(event) => setReason(event.target.value)}
                required
              />
            )}
          </Field>
          <p className="flex items-start gap-2 text-xs text-muted">
            <CalendarX2 aria-hidden className="mt-0.5 size-3.5 shrink-0" />
            Hasta que {clientName ?? 'el cliente'} lo firme, las cuotas siguen igual, pero no se le avisará de ellas como
            vencidas. El ticket caduca a los {DAY_CANCELLATION_EXPIRY_DAYS} días.
          </p>
        </CardContent>
      </Card>

      {state.status === 'error' ? (
        <p role="alert" className="rounded-sm bg-danger-soft px-3 py-2 text-sm text-danger">
          {state.message}
        </p>
      ) : null}

      <StickyActionBar>
        <Submit ready={ready} totalMinor={totalMinor} />
      </StickyActionBar>
    </form>
  );
}
