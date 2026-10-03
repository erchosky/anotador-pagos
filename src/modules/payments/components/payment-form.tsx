'use client';

import { useActionState, useEffect, useMemo, useRef, useState, useTransition } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useFormStatus } from 'react-dom';
import { Receipt, SlidersHorizontal, TriangleAlert } from 'lucide-react';
import { toast } from 'sonner';
import { formatShortDate, formatWeekRange, monthKeyOf } from '@/shared/dates';
import { formatMoney } from '@/shared/money';
import {
  Button,
  Card,
  CardContent,
  Chip,
  ChipRow,
  ConfirmDialog,
  DayInput,
  Field,
  Input,
  Money,
  MoneyInput,
  Select,
  StickyActionBar,
  Textarea,
  useLatestOnly,
} from '@/shared/ui';
import { previewAllocation, recordPaymentAction } from '../actions';
import { findLikelyDuplicate } from '../duplicate';
import type { PaymentFormOptions } from '../queries';

interface PlannedAllocation {
  billing_period_id: string;
  starts_on: string;
  ends_on: string;
  amount_minor: number;
}

function SubmitButton({
  disabled,
  label,
  pendingLabel,
  formAction,
  variant = 'primary',
  icon,
  testId,
}: {
  disabled: boolean;
  label: string;
  pendingLabel: string;
  formAction?: (formData: FormData) => void;
  variant?: 'primary' | 'secondary';
  icon: React.ReactNode;
  testId: string;
}) {
  const { pending } = useFormStatus();
  return (
    <Button type="submit" size="lg" block variant={variant} disabled={pending || disabled} formAction={formAction} data-testid={testId}>
      {icon}
      {pending ? pendingLabel : label}
    </Button>
  );
}

export function PaymentForm({
  options,
  today,
  idempotencyKey,
  preselectedPeriodId,
  notice,
}: {
  options: PaymentFormOptions;
  today: string;
  /** Generated once per rendered form, so a double submit is a no-op (BR-49). */
  idempotencyKey: string;
  /** Arriving from a week's "Registrar pago": that week is the one to cover (§17.4). */
  preselectedPeriodId?: string;
  /** Arriving from the CLIENT's «ya te he pagado» (0060): its figures fill the form, and recording closes it. */
  notice?: { id: string; amount_minor: number; paid_on: string; payment_method_id: string | null };
}) {
  const router = useRouter();
  const [state, action] = useActionState(recordPaymentAction, { status: 'idle' as const });
  const submitter = useRef<HTMLElement | null>(null);

  const preselected = options.outstandingWeeks.find((week) => week.id === preselectedPeriodId) ?? null;

  /**
   * What the OWNER is most likely typing, taken from the installments
   * themselves: never a fixed figure, because the rate can change and the
   * month can be half paid (§15).
   */
  const presets = useMemo(() => {
    const month = monthKeyOf(today);
    const current = options.outstandingWeeks.find((week) => week.starts_on <= today && today <= week.ends_on) ?? null;
    const overdueMinor = options.outstandingWeeks
      .filter((week) => week.ends_on < today)
      .reduce((sum, week) => sum + week.outstanding_minor, 0);
    const monthMinor = options.outstandingWeeks
      .filter((week) => monthKeyOf(week.starts_on) === month)
      .reduce((sum, week) => sum + week.outstanding_minor, 0);

    const candidates: Array<{ label: string; amount: number }> = [];
    if (current && current.outstanding_minor > 0) candidates.push({ label: 'Cuota actual', amount: current.outstanding_minor });
    if (overdueMinor > 0) candidates.push({ label: 'Todo lo vencido', amount: overdueMinor });
    if (monthMinor > 0) candidates.push({ label: 'Pendiente del mes', amount: monthMinor });

    // Two chips with the same figure would be two ways of saying one thing.
    const seen = new Set<number>();
    return candidates.filter((candidate) => {
      if (seen.has(candidate.amount)) return false;
      seen.add(candidate.amount);
      return true;
    });
  }, [options.outstandingWeeks, today]);

  const [amount, setAmount] = useState<number | null>(notice?.amount_minor ?? preselected?.outstanding_minor ?? null);
  const [paidOn, setPaidOn] = useState(notice?.paid_on ?? today);
  const [plan, setPlan] = useState<PlannedAllocation[]>([]);
  const [unallocated, setUnallocated] = useState(0);
  const [manual, setManual] = useState(preselected !== null);
  const [manualAmounts, setManualAmounts] = useState<Record<string, number>>(
    preselected ? { [preselected.id]: preselected.outstanding_minor } : {},
  );
  const [advanced, setAdvanced] = useState(false);
  const [pendingPreview, startPreview] = useTransition();
  const preview = useLatestOnly();
  const [confirming, setConfirming] = useState(false);
  // A ref, not state: the confirm handler submits in the same tick it sets it.
  const acknowledged = useRef(false);

  const [methodId, setMethodId] = useState(notice?.payment_method_id ?? options.defaultMethodId ?? '');
  const [pickedAccountId, setPickedAccountId] = useState(options.defaultAccountId ?? '');

  const method = options.methods.find((candidate) => candidate.id === methodId) ?? null;

  /**
   * The accounts this method belongs in — and nothing else, ever. A method
   * with no declared kind (the catch-all "Otro") fits anywhere. "Cambiar
   * cuenta" used to reopen the full list, incompatible accounts included; the
   * database refuses those (0030), so offering them was offering an error.
   */
  const fittingAccounts = useMemo(
    () =>
      method?.account_type
        ? options.accounts.filter((account) => account.type === method.account_type)
        : options.accounts,
    [method, options.accounts],
  );

  // Derived, not synchronised: the account is whatever was picked if it still
  // fits the method, otherwise the first account that does.
  const accountId = useMemo(() => {
    const picked = fittingAccounts.find((account) => account.id === pickedAccountId);
    return picked?.id ?? fittingAccounts[0]?.id ?? '';
  }, [pickedAccountId, fittingAccounts]);

  useEffect(() => {
    if (!amount || amount <= 0 || !options.agreementId) {
      preview.cancel();
      return;
    }
    startPreview(async () => {
      // Only the newest amount's answer is allowed to reach the screen.
      await preview.run(
        () => previewAllocation(options.agreementId, amount),
        (result) => {
          setPlan(result?.allocations ?? []);
          setUnallocated(result?.unallocated_minor ?? 0);
        },
      );
    });
  }, [amount, options.agreementId, preview]);

  const visiblePlan = amount && amount > 0 ? plan : [];
  const visibleUnallocated = amount && amount > 0 ? unallocated : 0;

  useEffect(() => {
    if (state.status === 'success') {
      const paymentId = state.data.payment_id;
      toast.success('Pago registrado', {
        action: options.clientName
          ? {
              label: 'Pedir confirmación',
              onClick: () => router.push(`/pagos/${paymentId}#confirmacion`),
            }
          : undefined,
      });
      router.push(`/pagos/${paymentId}`);
    }
    if (state.status === 'error') toast.error(state.message);
  }, [state, router, options.clientName]);

  const manualTotal = Object.values(manualAmounts).reduce((sum, value) => sum + value, 0);
  const manualValid = !manual || (amount !== null && manualTotal <= amount);

  /** Installments the manual split would push past what they owe (§3). */
  const overpaid = manual
    ? options.outstandingWeeks
        .map((week) => ({ week, excess: (manualAmounts[week.id] ?? 0) - week.outstanding_minor }))
        .filter((entry) => entry.excess > 0)
    : [];

  const duplicate = useMemo(
    () => findLikelyDuplicate(options.recentPayments, { amountMinor: amount, paidOn, methodId }),
    [options.recentPayments, amount, paidOn, methodId],
  );

  const allocationsField = manual
    ? JSON.stringify(
        Object.entries(manualAmounts)
          .filter(([, value]) => value > 0)
          .map(([billing_period_id, amount_minor]) => ({ billing_period_id, amount_minor })),
      )
    : 'auto';

  const needsConfirmation = overpaid.length > 0 || duplicate !== null;
  const canSubmit = Boolean(amount) && manualValid && accountId !== '';

  return (
    <>
      <form
        id="payment-form"
        action={action}
        className="space-y-4 pb-action-bar desk:pb-0"
        onSubmit={(event) => {
          // Remember which button sent the form: the warning dialog resubmits with it.
          submitter.current = (event.nativeEvent as SubmitEvent).submitter;
          if (needsConfirmation && !acknowledged.current) {
            event.preventDefault();
            setConfirming(true);
          }
        }}
      >
        <input type="hidden" name="agreementId" value={options.agreementId} />
        {notice ? <input type="hidden" name="noticeId" value={notice.id} /> : null}
        <input type="hidden" name="amountMinor" value={amount ?? ''} />
        <input type="hidden" name="idempotencyKey" value={idempotencyKey} />
        <input type="hidden" name="allocations" value={allocationsField} />
        <input type="hidden" name="destinationAccountId" value={accountId} />

        {/* `min-w-0` on the columns: a grid item will not shrink below its
            content unless told to, and the presets would widen the page. */}
        <div className="grid gap-4 lg:grid-cols-[1fr_1fr]">
          <Card className="min-w-0">
            <CardContent className="space-y-4">
              <Field
                label="Importe"
                required
                error={state.status === 'error' ? state.fieldErrors?.amountMinor : undefined}
              >
                {(props) => (
                  <MoneyInput {...props} value={amount} onValueChange={setAmount} autoFocus placeholder="0,00" />
                )}
              </Field>

              {presets.length > 0 ? (
                <ChipRow aria-label="Cantidades habituales" data-testid="amount-presets">
                  {presets.map((preset) => (
                    <Chip
                      key={preset.label}
                      selected={amount === preset.amount}
                      onClick={() => setAmount(preset.amount)}
                    >
                      {preset.label} · {formatMoney(preset.amount)}
                    </Chip>
                  ))}
                </ChipRow>
              ) : null}

              <Field label="Fecha" required>
                {(props) => <DayInput {...props} name="paidOn" today={today} value={paidOn} onValueChange={setPaidOn} max={today} required />}
              </Field>

              <Field label="Método" required>
                {(props) => (
                  <Select
                    {...props}
                    name="paymentMethodId"
                    required
                    value={methodId}
                    onChange={(event) => setMethodId(event.target.value)}
                  >
                    {options.methods.map((candidate) => (
                      <option key={candidate.id} value={candidate.id}>
                        {candidate.name}
                      </option>
                    ))}
                  </Select>
                )}
              </Field>

              {fittingAccounts.length === 0 ? (
                <p role="alert" className="rounded-sm bg-warning-soft px-3 py-2 text-sm text-warning">
                  No tienes ninguna cuenta donde pueda entrar {method?.name ?? 'este método'}.{' '}
                  <Link href="/finanzas/cuentas/nueva" className="underline">
                    Crea una cuenta de ese tipo
                  </Link>{' '}
                  o elige el método «Otro».
                </p>
              ) : fittingAccounts.length === 1 ? (
                <div>
                  <p className="text-sm font-medium">Dónde lo has recibido</p>
                  <p className="mt-1 text-sm text-muted">
                    <span className="font-medium text-text">{fittingAccounts[0]!.name}</span>
                    <span className="text-faint"> · la única cuenta de {method?.name ?? 'este método'}</span>
                  </p>
                </div>
              ) : (
                <Field label="Dónde lo has recibido" required>
                  {(props) => (
                    <Select
                      {...props}
                      value={accountId}
                      onChange={(event) => setPickedAccountId(event.target.value)}
                      required
                    >
                      {fittingAccounts.map((account) => (
                        <option key={account.id} value={account.id}>
                          {account.name}
                        </option>
                      ))}
                    </Select>
                  )}
                </Field>
              )}
            </CardContent>
          </Card>

          <Card className="min-w-0">
            <CardContent className="space-y-3">
              <div className="flex items-center justify-between gap-2">
                <p className="text-sm font-semibold">Este pago cubrirá</p>
                <Button type="button" variant="ghost" size="sm" onClick={() => setManual((value) => !value)}>
                  <SlidersHorizontal aria-hidden />
                  {manual ? 'Reparto automático' : 'Editar reparto'}
                </Button>
              </div>

              {!amount ? (
                <p className="text-sm text-muted">Escribe un importe para ver el reparto.</p>
              ) : manual ? (
                <ul className="space-y-2">
                  {options.outstandingWeeks.length === 0 ? (
                    <li className="text-sm text-muted">No hay cuotas pendientes.</li>
                  ) : null}
                  {options.outstandingWeeks.map((week) => {
                    const assigned = manualAmounts[week.id] ?? 0;
                    const excess = assigned - week.outstanding_minor;
                    return (
                      <li key={week.id} className="space-y-1">
                        <div className="flex items-center gap-3">
                          <div className="min-w-0 flex-1">
                            <p className="text-sm font-medium">{formatWeekRange(week)}</p>
                            <p className="text-xs text-muted">
                              pendiente <Money value={week.outstanding_minor} />
                            </p>
                          </div>
                          <div className="flex items-center gap-1">
                            <Button
                              type="button"
                              variant="secondary"
                              size="sm"
                              aria-label={`Cubrir lo pendiente de la cuota ${formatWeekRange(week)}`}
                              onClick={() =>
                                setManualAmounts((current) => ({ ...current, [week.id]: week.outstanding_minor }))
                              }
                            >
                              Todo
                            </Button>
                            <div className="w-32">
                              <MoneyInput
                                value={manualAmounts[week.id] ?? null}
                                onValueChange={(value) =>
                                  setManualAmounts((current) => ({ ...current, [week.id]: value ?? 0 }))
                                }
                                aria-label={`Importe para la cuota ${formatWeekRange(week)}`}
                              />
                            </div>
                          </div>
                        </div>
                        {excess > 0 ? (
                          <p className="rounded-sm bg-info-soft px-2 py-1 text-xs text-info" role="status">
                            Estás asignando <Money value={assigned} /> a una cuota que solo debe{' '}
                            <Money value={week.outstanding_minor} />: quedará sobrepagada en <Money value={excess} />.
                          </p>
                        ) : null}
                      </li>
                    );
                  })}
                  <li className="flex items-center justify-between border-t border-border pt-2 text-sm">
                    <span className="text-muted">Saldo restante</span>
                    <Money
                      value={(amount ?? 0) - manualTotal}
                      className={(amount ?? 0) - manualTotal < 0 ? 'font-semibold text-danger' : 'font-semibold'}
                    />
                  </li>
                </ul>
              ) : pendingPreview ? (
                <p className="text-sm text-muted">Calculando…</p>
              ) : visiblePlan.length === 0 ? (
                <p className="text-sm text-muted">
                  No hay cuotas pendientes: el importe quedará como saldo a favor
                  {options.clientName ? ` de ${options.clientName}` : ''}.
                </p>
              ) : (
                <ul className="space-y-1.5" data-testid="allocation-preview">
                  {visiblePlan.map((allocation) => (
                    <li key={allocation.billing_period_id} className="flex items-center justify-between text-sm">
                      <span>{formatWeekRange({ starts_on: allocation.starts_on, ends_on: allocation.ends_on })}</span>
                      <Money value={allocation.amount_minor} className="font-medium" />
                    </li>
                  ))}
                  <li className="flex items-center justify-between border-t border-border pt-1.5 text-sm text-muted">
                    <span>Saldo restante</span>
                    <Money value={visibleUnallocated} />
                  </li>
                </ul>
              )}

              {/* More money than is owed: nothing is lost — the surplus stays on
                  the payment as credit for the next periods — but say so first. */}
              {!manual && visibleUnallocated > 0 ? (
                <p role="status" className="rounded-sm bg-warning/10 px-3 py-2 text-xs text-warning" data-testid="overpayment-notice">
                  Este pago supera actualmente el importe pendiente en {formatMoney(visibleUnallocated)}. Ese sobrante quedará
                  como saldo a favor y se aplicará a los siguientes periodos. Puedes continuar si este es el pago recibido.
                </p>
              ) : null}

              {manual && !manualValid ? (
                <p role="alert" className="text-xs text-danger">
                  El reparto supera el importe del pago.
                </p>
              ) : null}
            </CardContent>
          </Card>
        </div>

        {duplicate ? (
          <p role="status" className="flex items-start gap-2 rounded-md bg-warning-soft px-3 py-2 text-sm text-warning">
            <TriangleAlert aria-hidden className="mt-0.5 size-4 shrink-0" />
            <span>
              Posible pago duplicado: ya existe un pago de {formatMoney(duplicate.amount_minor)} por{' '}
              {method?.name ?? 'este método'} el {formatShortDate(duplicate.paid_on)}.{' '}
              <Link href={`/pagos/${duplicate.id}`} className="underline">
                Verlo
              </Link>
              . Se te pedirá confirmación antes de registrar.
            </span>
          </p>
        ) : null}

        <button
          type="button"
          onClick={() => setAdvanced((value) => !value)}
          className="-my-2 min-h-11 text-sm text-muted underline-offset-2 hover:underline desk:my-0 desk:min-h-0"
        >
          {advanced ? 'Ocultar referencia y notas' : 'Añadir referencia o notas'}
        </button>

        {advanced ? (
          <Card>
            <CardContent className="space-y-4">
              <Field label="Referencia" hint="Por ejemplo el identificador de PayPal.">
                {(props) => <Input {...props} name="reference" maxLength={120} />}
              </Field>
              <Field label="Notas">{(props) => <Textarea {...props} name="notes" rows={3} maxLength={2000} />}</Field>
            </CardContent>
          </Card>
        ) : null}

        {state.status === 'error' ? (
          <p role="alert" className="rounded-md bg-danger-soft px-3 py-2 text-sm text-danger">
            {state.message}
          </p>
        ) : null}

        {/* One action: the money has already arrived, and this writes it down.
            A signed confirmation, if wanted, is asked for afterwards from the
            payment itself (V1: payments are recorded by the OWNER after
            external receipt; confirmations are optional evidence). */}
        {amount ? (
          <p className="text-center text-xs text-muted">
            Se registrará un ingreso de {formatMoney(amount)} en{' '}
            {options.accounts.find((account) => account.id === accountId)?.name ?? 'tu cuenta'}.
            {options.clientName ? ` Después podrás pedir a ${options.clientName} que lo confirme con su firma.` : ''}
          </p>
        ) : null}

        {/* The action always within a thumb's reach, with the figure on it:
            on a phone it sits above the tab bar, on a desktop it is just the
            last thing in the form. */}
        <StickyActionBar>
          <SubmitButton
            disabled={!canSubmit}
            formAction={action}
            label={`${needsConfirmation ? 'Revisar y registrar' : 'Registrar pago'}${amount ? ` · ${formatMoney(amount)}` : ''}`}
            pendingLabel="Registrando…"
            icon={<Receipt aria-hidden />}
            testId="record-payment"
          />
        </StickyActionBar>
      </form>

      <ConfirmDialog
        open={confirming}
        onOpenChange={setConfirming}
        title={overpaid.length > 0 ? 'Vas a sobrepagar una cuota' : 'Posible pago duplicado'}
        confirmLabel="Sí, registrar"
        confirmVariant="primary"
        onConfirm={() => {
          acknowledged.current = true;
          setConfirming(false);
          const form = document.getElementById('payment-form') as HTMLFormElement | null;
          const button = submitter.current instanceof HTMLButtonElement ? submitter.current : undefined;
          form?.requestSubmit(button);
        }}
      >
        {overpaid.map(({ week, excess }) => (
          <dl key={week.id} className="grid grid-cols-[1fr_auto] gap-x-4 gap-y-1 rounded-sm bg-surface-muted px-3 py-2 text-sm">
            <dt className="col-span-2 font-medium">{formatWeekRange(week)}</dt>
            <dt className="text-muted">Pendiente de esta cuota</dt>
            <dd>
              <Money value={week.outstanding_minor} />
            </dd>
            <dt className="text-muted">Estás asignando</dt>
            <dd>
              <Money value={manualAmounts[week.id] ?? 0} />
            </dd>
            <dt className="text-muted">Quedará sobrepagada en</dt>
            <dd className="font-semibold text-info">
              <Money value={excess} />
            </dd>
          </dl>
        ))}
        {duplicate ? (
          <p className="text-sm text-muted">
            Ya existe un pago de {formatMoney(duplicate.amount_minor)} por {method?.name ?? 'este método'} el{' '}
            {formatShortDate(duplicate.paid_on)}. Si son dos pagos distintos, continúa.
          </p>
        ) : null}
      </ConfirmDialog>
    </>
  );
}
