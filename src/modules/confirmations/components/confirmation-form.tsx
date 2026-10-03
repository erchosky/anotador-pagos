'use client';

import { useActionState, useEffect, useState } from 'react';
import { useFormStatus } from 'react-dom';
import { Check, PenTool } from 'lucide-react';
import { toast } from 'sonner';
import { formatMoney } from '@/shared/money';
import { Button, Card, CardContent, Checkbox, Chip, ChipRow, Money, MoneyInput, StickyActionBar, cn } from '@/shared/ui';
import { confirmPaymentAction } from '../actions';
import { SignaturePad } from './signature-pad';

function SubmitButton({ ready, totalMinor }: { ready: boolean; totalMinor: number }) {
  const { pending } = useFormStatus();
  return (
    <Button type="submit" size="lg" block disabled={pending || !ready} data-testid="confirm-submit">
      <Check aria-hidden />
      {pending ? 'Confirmando…' : `Firmar y confirmar · ${formatMoney(totalMinor)}`}
    </Button>
  );
}

/** The quick choices for a voluntary extra, in minor units. "Sin extra" is the default. */
const EXTRA_PRESETS: Array<{ label: string; value: number }> = [
  { label: '+5 €', value: 500 },
  { label: '+10 €', value: 1000 },
  { label: '+20 €', value: 2000 },
];

type ExtraChoice = 'none' | 'preset' | 'other';

/**
 * Review, optionally add an extra, sign, tick, confirm. The tick is the
 * statement being accepted, the signature is the extra evidence beside it
 * (§11, §14). The extra is opt-in: nothing is preselected, and the button
 * always says the total that will be signed.
 */
export function ConfirmationForm({
  token,
  paymentId,
  statement,
  baseAmountMinor,
  maxExtraMinor,
}: {
  /** The link's token, when the CLIENT arrived through the link. */
  token?: string;
  /** The payment, when they arrived through their own Pagos screen. */
  paymentId?: string;
  statement: string;
  /** What the OWNER recorded: the amount the statement names. */
  baseAmountMinor: number;
  /** The ceiling for an extra (workspace setting). */
  maxExtraMinor: number;
}) {
  const [state, action] = useActionState(confirmPaymentAction, { status: 'idle' as const });
  const [signature, setSignature] = useState<Blob | null>(null);
  const [accepted, setAccepted] = useState(false);
  const [choice, setChoice] = useState<ExtraChoice>('none');
  const [preset, setPreset] = useState<number>(0);
  const [other, setOther] = useState<number | null>(null);

  useEffect(() => {
    if (state.status === 'error') toast.error(state.message);
  }, [state]);

  const extraMinor = choice === 'preset' ? preset : choice === 'other' ? (other ?? 0) : 0;
  const extraValid = extraMinor >= 0 && extraMinor <= maxExtraMinor && (choice !== 'other' || (other !== null && other > 0));
  const totalMinor = baseAmountMinor + extraMinor;
  const ready = signature !== null && accepted && extraValid;

  const statementWithExtra =
    extraMinor > 0
      ? `${statement} Además, añado voluntariamente un extra de ${formatMoney(extraMinor)}, con lo que el total entregado es de ${formatMoney(totalMinor)}.`
      : statement;

  return (
    <form
      action={(formData) => {
        if (signature) {
          formData.set('signature', new File([signature], 'firma.png', { type: 'image/png' }));
        }
        formData.set('extraMinor', String(extraMinor));
        action(formData);
      }}
      className="space-y-4 pb-action-bar desk:pb-0"
    >
      {token ? <input type="hidden" name="token" value={token} /> : null}
      {paymentId ? <input type="hidden" name="paymentId" value={paymentId} /> : null}

      <Card>
        <CardContent className="space-y-3" data-testid="extra-section">
          <div>
            <p className="text-sm font-semibold">Si quieres, puedes añadir un extra.</p>
            <p className="text-xs text-muted">Es opcional y va aparte del pago.</p>
          </div>

          <ChipRow wrap role="radiogroup" aria-label="Extra">
            <Chip role="radio" selected={choice === 'none'} onClick={() => setChoice('none')} data-testid="extra-none">
              Sin extra
            </Chip>
            {EXTRA_PRESETS.filter((p) => p.value <= maxExtraMinor).map((p) => (
              <Chip
                key={p.value}
                role="radio"
                selected={choice === 'preset' && preset === p.value}
                onClick={() => {
                  setChoice('preset');
                  setPreset(p.value);
                }}
                data-testid={`extra-${p.value}`}
              >
                {p.label}
              </Chip>
            ))}
            <Chip role="radio" selected={choice === 'other'} onClick={() => setChoice('other')} data-testid="extra-other">
              Otro importe
            </Chip>
          </ChipRow>

          {choice === 'other' ? (
            <div className="space-y-1">
              <label className="block text-xs text-muted" htmlFor="extra-other-amount">
                Importe del extra (máximo {formatMoney(maxExtraMinor)})
              </label>
              <MoneyInput id="extra-other-amount" value={other} onValueChange={setOther} autoFocus data-testid="extra-other-amount" />
              {other !== null && other > maxExtraMinor ? (
                <p className="text-xs text-danger">El extra no puede superar {formatMoney(maxExtraMinor)}.</p>
              ) : null}
            </div>
          ) : null}

          <dl className="grid grid-cols-[1fr_auto] gap-x-4 gap-y-1 border-t border-border pt-3 text-sm" data-testid="confirmation-totals">
            <dt className="text-muted">Pago</dt>
            <dd className="text-right font-medium">
              <Money value={baseAmountMinor} />
            </dd>
            <dt className="text-muted">Extra</dt>
            <dd className="text-right font-medium" data-testid="extra-amount">
              {extraMinor > 0 ? <Money value={extraMinor} /> : '—'}
            </dd>
            <dt className="font-semibold">Total</dt>
            <dd className="text-right text-base font-semibold" data-testid="confirmation-total">
              <Money value={totalMinor} />
            </dd>
          </dl>
        </CardContent>
      </Card>

      <Card>
        <CardContent className="space-y-3">
          <p className="flex items-center gap-2 text-sm font-semibold">
            <PenTool aria-hidden className="size-4 text-muted" />
            Firma de confirmación
          </p>

          <SignaturePad onChange={setSignature} />

          <label
            className={cn(
              'flex cursor-pointer items-start gap-3 rounded-md border p-4 transition-colors',
              accepted ? 'border-accent bg-accent-soft/30' : 'border-border hover:bg-surface-muted',
            )}
          >
            <Checkbox
              name="accepted"
              checked={accepted}
              onChange={(event) => setAccepted(event.target.checked)}
              className="mt-0.5"
              required
            />
            <span className="text-sm leading-relaxed" data-testid="statement">
              {statementWithExtra}
            </span>
          </label>
        </CardContent>
      </Card>

      {state.status === 'error' ? (
        <p role="alert" className="rounded-sm bg-danger-soft px-3 py-2 text-sm text-danger">
          {state.message}
        </p>
      ) : null}

      <StickyActionBar>
        <SubmitButton ready={ready} totalMinor={totalMinor} />
        {!ready ? (
          <p className="pt-2 text-center text-xs text-muted">
            {signature === null
              ? 'Firma para poder confirmar.'
              : !accepted
                ? 'Marca la casilla para poder confirmar.'
                : 'Indica el importe del extra o elige «Sin extra».'}
          </p>
        ) : null}
      </StickyActionBar>
    </form>
  );
}
