'use client';

import { useActionState, useEffect, useState } from 'react';
import { useFormStatus } from 'react-dom';
import Link from 'next/link';
import { CalendarOff, Pause, RefreshCw, Tag, Trash2 } from 'lucide-react';
import { toast } from 'sonner';
import { formatMoney } from '@/shared/money';
import { formatMonth, formatMonthTitle, formatShortDate, formatWeekRange, monthKeyOf } from '@/shared/dates';
import { selectableMonthStarts, simulateRateChange } from '../rate-simulation';
import {
  Badge,
  Button,
  Card,
  CardContent,
  Field,
  Input,
  List,
  MoneyInput,
  Row,
  Textarea,
  useActionOutcome,
} from '@/shared/ui';
import {
  ensurePeriodsAction,
  pauseAgreementAction,
  removePauseAction,
  setRateAction,
} from '../actions';
import type { AgreementView } from '../queries';

function Pending({ idle, busy }: { idle: string; busy: string }) {
  const { pending } = useFormStatus();
  return <>{pending ? busy : idle}</>;
}

export function RateSettings({ agreement }: { agreement: AgreementView }) {
  const [state, setRate] = useActionState(setRateAction, { status: 'idle' as const });
  const [step, setStep] = useState<'view' | 'edit' | 'confirm'>('view');
  const [amount, setAmount] = useState<number | null>(agreement.currentRateMinor);
  // The months the OWNER may pick: from the first one that has not started (0054).
  const choices = selectableMonthStarts(agreement.today, 12);
  const [effectiveFrom, setEffectiveFrom] = useState<string>(choices[0] ?? agreement.today);

  const simulation = simulateRateChange({
    currentRateMinor: agreement.currentRateMinor,
    proposedRateMinor: amount,
    effectiveFrom,
    pauses: agreement.pauses,
  });
  const currentRate = agreement.rates.find((r) => r.is_current) ?? null;

  useActionOutcome(state, (result) => {
    if (result.status === 'success') setStep('view');
  });

  useEffect(() => {
    if (state.status === 'success') toast.success('Tarifa actualizada');
    if (state.status === 'error') toast.error(state.message);
  }, [state]);

  return (
    <div className="space-y-3">
      <Card>
        <CardContent className="space-y-3">
          <div className="flex items-baseline justify-between gap-3">
            <div>
              <p className="text-xs font-semibold uppercase tracking-wide text-muted">Tarifa mensual actual</p>
              <p className="text-xl font-semibold tabular" data-testid="current-rate">
                {agreement.currentRateMinor === null ? '—' : formatMoney(agreement.currentRateMinor)}
                <span className="text-sm font-normal text-muted"> / mes</span>
              </p>
              {currentRate ? <p className="text-xs text-muted">Vigente desde {formatMonth(monthKeyOf(currentRate.effective_from))}</p> : null}
              <p className="text-xs text-muted">Se paga en cuatro cuotas al mes: días 1–7, 8–14, 15–21 y 22–fin de mes.</p>
            </div>
            {step === 'view' ? (
              <Button variant="secondary" size="sm" onClick={() => setStep('edit')}>
                <Tag aria-hidden />
                Cambiar tarifa
              </Button>
            ) : null}
          </div>

          {step !== 'view' ? (
            <form action={setRate} className="space-y-3 border-t border-border pt-3">
              <input type="hidden" name="agreementId" value={agreement.id} />
              <input type="hidden" name="amountMinor" value={amount ?? ''} />
              <input type="hidden" name="effectiveFrom" value={effectiveFrom} />

              {step === 'edit' ? (
                <>
                  <p className="text-sm text-muted">
                    La nueva tarifa mensual se aplica desde el mes que elijas. Los meses anteriores, incluido el que está
                    en curso, no cambian.
                  </p>

                  <Field label="Nueva tarifa mensual" required>
                    {(props) => <MoneyInput {...props} value={amount} onValueChange={setAmount} autoFocus />}
                  </Field>

                  <Field label="Desde el mes" required>
                    {(props) => (
                      <select
                        {...props}
                        className="h-10 w-full rounded-sm border border-border bg-surface px-3 text-sm"
                        value={effectiveFrom}
                        onChange={(event) => setEffectiveFrom(event.target.value)}
                        data-testid="rate-period"
                      >
                        {choices.map((choice) => (
                          <option key={choice} value={choice}>
                            {formatMonthTitle(monthKeyOf(choice))}
                          </option>
                        ))}
                      </select>
                    )}
                  </Field>

                  {simulation.valid && simulation.month ? (
                    <div className="space-y-1.5 rounded-sm bg-surface-muted px-3 py-2.5 text-sm" data-testid="rate-simulation">
                      <p className="font-medium">Qué cambiaría</p>
                      <p className="text-muted">
                        De {formatMoney(simulation.currentRateMinor)} a {formatMoney(simulation.proposedRateMinor)} al mes:{' '}
                        <span className={simulation.monthlyDifferenceMinor >= 0 ? 'text-positive' : 'text-danger'}>
                          {simulation.monthlyDifferenceMinor >= 0 ? '+' : ''}
                          {formatMoney(simulation.monthlyDifferenceMinor)}
                        </span>{' '}
                        cada mes desde {formatMonth(simulation.month)}.
                      </p>
                      <p className="text-muted">
                        Cuotas de {formatMonth(simulation.month)}:{' '}
                        {simulation.installments.map((i) => `${formatWeekRange(i)} ${formatMoney(i.amount_minor)}`).join(' · ')}.
                      </p>
                    </div>
                  ) : null}

                  <div className="flex gap-2">
                    <Button type="button" disabled={!amount || !simulation.valid || amount === agreement.currentRateMinor} onClick={() => setStep('confirm')}>
                      Continuar
                    </Button>
                    <Button type="button" variant="ghost" onClick={() => setStep('view')}>
                      Cancelar
                    </Button>
                  </div>
                </>
              ) : (
                <>
                  <div className="space-y-1.5 rounded-sm border border-warning/40 bg-surface-muted px-3 py-2.5 text-sm" data-testid="rate-confirmation">
                    <p className="font-medium">Confirmar el cambio de tarifa</p>
                    <p>
                      La tarifa mensual cambiará de <strong>{formatMoney(agreement.currentRateMinor ?? 0)}</strong> a{' '}
                      <strong>{formatMoney(amount ?? 0)}</strong> a partir de{' '}
                      <strong>{formatMonth(monthKeyOf(effectiveFrom))}</strong>.
                    </p>
                    <p className="text-muted">Los meses anteriores permanecerán sin cambios. El cambio queda registrado en la actividad.</p>
                  </div>
                  <div className="flex gap-2">
                    <Button type="submit">
                      <Pending idle="Confirmar cambio" busy="Guardando…" />
                    </Button>
                    <Button type="button" variant="ghost" onClick={() => setStep('edit')}>
                      Volver
                    </Button>
                  </div>
                </>
              )}
            </form>
          ) : null}
        </CardContent>
      </Card>

      {agreement.rates.length > 1 ? (
        <List>
          {agreement.rates.map((rate) => (
            <Row
              key={rate.id}
              title={`${formatMoney(rate.amount_minor)} / mes`}
              subtitle={
                rate.effective_until
                  ? `${formatMonthTitle(monthKeyOf(rate.effective_from))} – ${formatMonth(monthKeyOf(rate.effective_until))} (excluido)`
                  : `Desde ${formatMonth(monthKeyOf(rate.effective_from))}`
              }
              trailing={rate.is_current ? <Badge tone="accent">Vigente</Badge> : null}
            />
          ))}
        </List>
      ) : null}
    </div>
  );
}

export function PauseSettings({ agreement }: { agreement: AgreementView }) {
  const [state, pause] = useActionState(pauseAgreementAction, { status: 'idle' as const });
  const [removeState, remove] = useActionState(removePauseAction, { status: 'idle' as const });
  const [adding, setAdding] = useState(false);

  useActionOutcome(state, (result) => {
    if (result.status === 'success') setAdding(false);
  });

  useEffect(() => {
    if (state.status === 'success') toast.success('Pausa registrada');
    if (state.status === 'error') toast.error(state.message);
  }, [state]);

  useEffect(() => {
    if (removeState.status === 'success') toast.success('Pausa eliminada');
    if (removeState.status === 'error') toast.error(removeState.message);
  }, [removeState]);

  return (
    <div className="space-y-3">
      {agreement.pauses.length > 0 ? (
        <List>
          {agreement.pauses.map((item) => (
            <Row
              key={item.id}
              leading={<CalendarOff aria-hidden />}
              title={`${formatShortDate(item.starts_on)} – ${formatShortDate(item.ends_on)}`}
              subtitle={item.reason ?? undefined}
              trailing={
                <div className="flex items-center gap-2">
                  {item.is_active ? <Badge tone="warning">En curso</Badge> : null}
                  {item.is_future ? <Badge>Programada</Badge> : null}
                  <form action={remove}>
                    <input type="hidden" name="pauseId" value={item.id} />
                    <Button type="submit" variant="ghost" size="icon" aria-label="Eliminar pausa">
                      <Trash2 aria-hidden />
                    </Button>
                  </form>
                </div>
              }
            />
          ))}
        </List>
      ) : null}

      {adding ? (
        <Card>
          <CardContent>
            <form action={pause} className="space-y-3">
              <input type="hidden" name="agreementId" value={agreement.id} />

              <p className="text-sm text-muted">
                No se generará ninguna cuota que toque estas fechas, ni siquiera parcialmente, y no habrá
                recordatorios de cobro. Solo afecta a meses que todavía no han empezado: las cuotas de un mes se
                crean el día 1.
              </p>
              <p className="text-sm text-muted">
                Para no cobrar unos días de este mes o de uno pasado, usa{' '}
                <Link href="/dias-cancelados/nuevo" className="font-medium text-accent underline-offset-2 hover:underline">
                  Cancelar días
                </Link>
                .
              </p>

              <Field label="Desde" required>
                {(props) => <Input {...props} name="startsOn" type="date" required />}
              </Field>

              <Field
                label="Hasta"
                required
                error={state.status === 'error' ? state.fieldErrors?.endsOn : undefined}
              >
                {(props) => <Input {...props} name="endsOn" type="date" required />}
              </Field>

              <Field label="Motivo">
                {(props) => <Textarea {...props} name="reason" rows={2} maxLength={280} placeholder="Vacaciones" />}
              </Field>

              <div className="flex gap-2">
                <Button type="submit">
                  <Pending idle="Registrar pausa" busy="Guardando…" />
                </Button>
                <Button type="button" variant="ghost" onClick={() => setAdding(false)}>
                  Cancelar
                </Button>
              </div>
            </form>
          </CardContent>
        </Card>
      ) : (
        <Button variant="secondary" size="sm" onClick={() => setAdding(true)}>
          <Pause aria-hidden />
          Pausar el acuerdo
        </Button>
      )}
    </div>
  );
}

export function EnsurePeriodsButton() {
  const [state, ensure] = useActionState(ensurePeriodsAction, { status: 'idle' as const });

  useEffect(() => {
    if (state.status === 'success') {
      toast.success(
        state.data.created > 0
          ? `${state.data.created} ${state.data.created === 1 ? 'cuota generada' : 'cuotas generadas'}`
          : 'Ya estaba todo al día',
      );
    }
    if (state.status === 'error') toast.error(state.message);
  }, [state]);

  return (
    <form action={ensure}>
      <Button type="submit" variant="ghost" size="sm">
        <RefreshCw aria-hidden />
        <Pending idle="Generar cuotas que falten" busy="Comprobando…" />
      </Button>
    </form>
  );
}
