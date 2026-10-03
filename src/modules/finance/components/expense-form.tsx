'use client';

import { useActionState, useEffect, useState } from 'react';
import { useRouter } from 'next/navigation';
import { useFormStatus } from 'react-dom';
import { ChevronDown, Coins, SlidersHorizontal } from 'lucide-react';
import { toast } from 'sonner';
import { formatMoney } from '@/shared/money';
import { Button, Card, CardContent, DayInput, Field, Input, Money, MoneyInput, Select, Textarea } from '@/shared/ui';
import { recordExpenseAction } from '../actions';
import type { AccountRow, CatalogueItem, SourceFunds } from '../queries';

function SubmitButton({ disabled }: { disabled: boolean }) {
  const { pending } = useFormStatus();
  return (
    <Button type="submit" size="lg" block disabled={pending || disabled}>
      <Coins aria-hidden />
      {pending ? 'Guardando…' : 'Registrar gasto'}
    </Button>
  );
}

export function ExpenseForm({
  accounts,
  categories,
  fundsByAccount,
  today,
  idempotencyKey,
  defaultAccountId,
}: {
  accounts: AccountRow[];
  categories: CatalogueItem[];
  fundsByAccount: Record<string, SourceFunds[]>;
  today: string;
  idempotencyKey: string;
  /** Where the last expense came from; most spending repeats. */
  defaultAccountId: string | null;
}) {
  const router = useRouter();
  const [state, action] = useActionState(recordExpenseAction, { status: 'idle' as const });
  const [amount, setAmount] = useState<number | null>(null);
  const [accountId, setAccountId] = useState(defaultAccountId ?? accounts[0]?.id ?? '');
  const [manual, setManual] = useState(false);
  const [split, setSplit] = useState<Record<string, number>>({});
  const [advanced, setAdvanced] = useState(false);

  const funds = fundsByAccount[accountId] ?? [];
  const available = funds.reduce((sum, fund) => sum + fund.remaining_minor, 0);

  useEffect(() => {
    if (state.status === 'success') {
      toast.success('Gasto registrado');
      router.push('/finanzas/gastos');
    }
    if (state.status === 'error') toast.error(state.message);
  }, [state, router]);

  // What FIFO would take, shown before saving so there are no surprises (§92).
  const preview: Array<{ name: string; amount: number }> = [];
  if (!manual && amount) {
    let remaining = amount;
    for (const fund of funds) {
      if (remaining <= 0) break;
      const take = Math.min(remaining, fund.remaining_minor);
      preview.push({ name: fund.name, amount: take });
      remaining -= take;
    }
  }

  const splitTotal = Object.values(split).reduce((sum, value) => sum + value, 0);
  const splitValid = !manual || (amount !== null && splitTotal === amount);
  const enoughFunds = amount === null || amount <= available;

  return (
    <form action={action} className="space-y-4">
      <input type="hidden" name="amountMinor" value={amount ?? ''} />
      <input type="hidden" name="idempotencyKey" value={idempotencyKey} />
      <input
        type="hidden"
        name="funding"
        value={
          manual
            ? JSON.stringify(
                Object.entries(split)
                  .filter(([, value]) => value > 0)
                  .map(([source_id, amount_minor]) => ({ source_id, amount_minor })),
              )
            : 'auto'
        }
      />

      <Card>
        <CardContent className="space-y-4">
          <Field label="Importe" required>
            {(props) => <MoneyInput {...props} value={amount} onValueChange={setAmount} autoFocus placeholder="0,00" />}
          </Field>

          <Field label="Cuenta" required hint={`Disponible: ${formatMoney(available)}`}>
            {(props) => (
              <Select
                {...props}
                name="accountId"
                required
                value={accountId}
                onChange={(event) => {
                  setAccountId(event.target.value);
                  setSplit({});
                }}
              >
                {accounts.map((account) => (
                  <option key={account.id} value={account.id}>
                    {account.name}
                  </option>
                ))}
              </Select>
            )}
          </Field>

          <Field label="Categoría" required>
            {(props) => (
              <Select {...props} name="categoryId" required defaultValue={categories[0]?.id}>
                {categories.map((category) => (
                  <option key={category.id} value={category.id}>
                    {category.name}
                  </option>
                ))}
              </Select>
            )}
          </Field>

          <Field label="Fecha" required>
            {(props) => <DayInput {...props} name="occurredOn" today={today} defaultValue={today} required />}
          </Field>

          <Field label="Descripción">
            {(props) => <Input {...props} name="description" maxLength={200} placeholder="Compra del súper" />}
          </Field>
        </CardContent>
      </Card>

      <Card>
        <CardContent className="space-y-3">
          <div className="flex items-center justify-between gap-2">
            <p className="text-sm font-semibold">De dónde sale el dinero</p>
            <Button type="button" variant="ghost" size="sm" onClick={() => setManual((value) => !value)}>
              <SlidersHorizontal aria-hidden />
              {manual ? 'Automático' : 'Elegir fuentes'}
            </Button>
          </div>

          {manual ? (
            <ul className="space-y-2">
              {funds.map((fund) => (
                <li key={fund.source_id} className="flex items-center gap-3">
                  <div className="min-w-0 flex-1">
                    <p className="text-sm font-medium">{fund.name}</p>
                    <p className="text-xs text-muted">
                      disponible <Money value={fund.remaining_minor} />
                    </p>
                  </div>
                  <div className="w-32">
                    <MoneyInput
                      value={split[fund.source_id] ?? null}
                      onValueChange={(value) => setSplit((current) => ({ ...current, [fund.source_id]: value ?? 0 }))}
                      aria-label={`Importe desde ${fund.name}`}
                    />
                  </div>
                </li>
              ))}
              <li className="flex items-center justify-between border-t border-border pt-2 text-sm">
                <span className="text-muted">Repartido</span>
                <Money value={splitTotal} className={splitValid ? 'font-semibold' : 'font-semibold text-danger'} />
              </li>
            </ul>
          ) : !amount ? (
            <p className="text-sm text-muted">Escribe un importe para ver de qué ingresos saldría.</p>
          ) : preview.length === 0 ? (
            <p className="text-sm text-muted">No hay fondos disponibles en esta cuenta.</p>
          ) : (
            <ul className="space-y-1.5">
              {preview.map((item) => (
                <li key={item.name} className="flex items-center justify-between text-sm">
                  <span>{item.name}</span>
                  <Money value={item.amount} className="font-medium" />
                </li>
              ))}
            </ul>
          )}

          {!enoughFunds ? (
            <p role="alert" className="text-xs text-danger">
              No hay saldo suficiente en esta cuenta.
            </p>
          ) : null}
          {manual && !splitValid ? (
            <p role="alert" className="text-xs text-danger">
              El reparto debe sumar exactamente el importe del gasto.
            </p>
          ) : null}
        </CardContent>
      </Card>

      <button
        type="button"
        onClick={() => setAdvanced((value) => !value)}
        className="flex items-center gap-1 text-sm text-muted"
      >
        <ChevronDown aria-hidden className={advanced ? 'size-4 rotate-180' : 'size-4'} />
        Más opciones
      </button>

      {advanced ? (
        <Card>
          <CardContent>
            <Field label="Notas">{(props) => <Textarea {...props} name="notes" rows={3} maxLength={2000} />}</Field>
          </CardContent>
        </Card>
      ) : null}

      {state.status === 'error' ? (
        <p role="alert" className="rounded-md bg-danger-soft px-3 py-2 text-sm text-danger">
          {state.message}
        </p>
      ) : null}

      <SubmitButton disabled={!amount || !splitValid || !enoughFunds} />
    </form>
  );
}
