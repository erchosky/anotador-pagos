import { formatDayMonth, formatWeekRange, isDateOnly, type DateOnly } from '@/shared/dates';
import { formatMoney } from '@/shared/money';
import { isInternalPath } from '@/shared/validation/internal-path';

/**
 * What a push says (Feature B). Pure, unit-tested.
 *
 * Until 2026-09-27 every push was deliberately generic — no amount, no name —
 * because a lock screen can be read by anyone nearby. The OWNER asked for the
 * opposite (0064): a friendly tone, the amount the CLIENT has to pay and the
 * CLIENT's name on the OWNER's side. The trade is theirs to make; whoever wants
 * the old privacy back sets «Mostrar previsualizaciones: si está desbloqueado»
 * on the phone. Dates and amounts come from the notification's own payload,
 * written when it was created, so a push says what the inbox says.
 *
 * Emojis only where they carry the mood: the payment day and an extra.
 */
export type PushableNotification =
  | 'PAYMENT_CONFIRMED'
  | 'WEEK_PUBLISHED'
  | 'WEEK_UPDATED'
  | 'PAYMENT_CONFIRMATION_REQUESTED'
  | 'INSTALLMENT_OVERDUE'
  | 'DAY_CANCELLATION_REQUESTED'
  | 'DAY_CANCELLATION_CONFIRMED'
  | 'DAY_CANCELLATION_ANNULLED'
  | 'INSTALLMENT_DUE_SOON'
  | 'PAYMENT_NOTICE_SUBMITTED'
  | 'PAYMENT_NOTICE_DISMISSED'
  | 'AGREEMENT_ENDED'
  | 'AGREEMENT_REOPENED'
  | 'PAYMENT_DAY'
  | 'PAYMENT_OVERDUE';

export interface PushPayload {
  title: string;
  body: string;
  /** Where the tap lands; always a path inside the app. */
  url: string;
  tag: string;
  /** Unread notices of the person, for the number on the installed app's icon. A count, never content. */
  badge?: number;
}

/** Everything a push may say, gathered by `send.ts` from the notification and what it points at. */
export interface PushContext {
  id: string;
  type: string;
  deepLink: string | null;
  payload: Record<string, unknown>;
  /** The recipient's role in the workspace; `PAYMENT_DAY` reaches both sides. */
  role: 'OWNER' | 'CLIENT' | null;
  /** The CLIENT's display name, for the OWNER's pushes. */
  clientName: string | null;
  /** The installment's amount, for a newly published one (its payload carries none). */
  periodAmountMinor: number | null;
}

interface Copy {
  title: string;
  body: string;
}

const PUSHABLE = new Set<string>([
  'PAYMENT_CONFIRMED',
  'WEEK_PUBLISHED',
  'WEEK_UPDATED',
  'PAYMENT_CONFIRMATION_REQUESTED',
  'INSTALLMENT_OVERDUE',
  'DAY_CANCELLATION_REQUESTED',
  'DAY_CANCELLATION_CONFIRMED',
  'DAY_CANCELLATION_ANNULLED',
  'INSTALLMENT_DUE_SOON',
  'PAYMENT_NOTICE_SUBMITTED',
  'PAYMENT_NOTICE_DISMISSED',
  'AGREEMENT_ENDED',
  'AGREEMENT_REOPENED',
  'PAYMENT_DAY',
  'PAYMENT_OVERDUE',
] satisfies PushableNotification[]);

export function isPushable(type: string): type is PushableNotification {
  return PUSHABLE.has(type);
}

/**
 * Whether this particular notice goes to the phone. The OWNER's overdue
 * reminder stays in the inbox every week the installment is owed, but only the
 * first of each installment (`first`, 0064) makes the phone buzz.
 */
export function shouldPush(context: Pick<PushContext, 'type' | 'payload'>): boolean {
  if (!isPushable(context.type)) return false;
  if (context.type === 'PAYMENT_OVERDUE') return context.payload['first'] === true;
  return true;
}

function minor(value: unknown): number | null {
  const n = typeof value === 'string' && /^\d+$/.test(value) ? Number(value) : value;
  return typeof n === 'number' && Number.isSafeInteger(n) && n >= 0 ? n : null;
}

/** "75 €", "75,50 €". */
function money(value: number): string {
  return formatMoney(value, { compactDecimals: true });
}

function dateOf(value: unknown): DateOnly | null {
  return isDateOnly(value) ? value : null;
}

/** "1 al 7 oct", "29 sept al 5 oct". */
function span(startsOn: DateOnly, endsOn: DateOnly): string {
  const start = startsOn.slice(0, 7) === endsOn.slice(0, 7) ? String(Number(startsOn.slice(8, 10))) : formatDayMonth(startsOn);
  return `${start} al ${formatDayMonth(endsOn)}`;
}

function copyFor(context: PushContext): Copy {
  const p = context.payload;
  const name = context.clientName?.trim() || 'Tu cliente';
  const outstanding = minor(p['outstanding_minor']);
  const amount = minor(p['amount_minor']);
  const startsOn = dateOf(p['starts_on']);
  const endsOn = dateOf(p['ends_on']);

  switch (context.type as PushableNotification) {
    case 'PAYMENT_DAY':
      return context.role === 'OWNER'
        ? {
            title: '¡Hoy es día de pago! 😃',
            body: outstanding ? `${name} tiene que pagarte ${money(outstanding)} hoy.` : `${name} tiene que pagarte hoy.`,
          }
        : {
            title: '¡Hoy es día de pago! 😃',
            body: outstanding ? `Te tocan ${money(outstanding)}. Entra para ver la cuota.` : 'Entra para ver la cuota.',
          };
    case 'PAYMENT_OVERDUE': {
      const when = startsOn && endsOn ? ` (${formatWeekRange({ starts_on: startsOn, ends_on: endsOn })})` : '';
      return {
        title: 'Cuota sin cobrar',
        body: outstanding ? `${name} aún te debe ${money(outstanding)}${when}.` : `${name} aún tiene una cuota pendiente${when}.`,
      };
    }
    case 'INSTALLMENT_DUE_SOON':
      return {
        title: 'Mañana es día de pago',
        body: outstanding ? `Recuerda: mañana tocan ${money(outstanding)}.` : 'Entra para ver la cuota.',
      };
    case 'INSTALLMENT_OVERDUE':
      return {
        title: 'Se te ha pasado la cuota',
        body: outstanding
          ? `Aún quedan ${money(outstanding)} por pagar. Cuando puedas, ponte al día.`
          : 'Cuando puedas, ponte al día.',
      };
    case 'WEEK_PUBLISHED': {
      const due = context.periodAmountMinor;
      const detail = startsOn && endsOn ? `Del ${span(startsOn, endsOn)}${due ? `: ${money(due)}` : ''}. ` : '';
      return { title: 'Ya tienes tu cuota nueva', body: `${detail}Entra para ver el trabajo hecho.` };
    }
    case 'WEEK_UPDATED':
      return {
        title: 'Tu cuota se ha actualizado',
        body: `${startsOn && endsOn ? `Cuota del ${span(startsOn, endsOn)}. ` : ''}Entra para ver qué ha cambiado.`,
      };
    case 'PAYMENT_CONFIRMATION_REQUESTED':
      return {
        title: 'Tienes un pago por firmar',
        body: amount ? `Pago de ${money(amount)}. Fírmalo cuando puedas.` : 'Fírmalo cuando puedas.',
      };
    case 'PAYMENT_CONFIRMED': {
      // `amount_minor` is what was signed in total: the payment plus the extra.
      const extra = minor(p['extra_minor']) ?? 0;
      if (amount && extra > 0 && amount > extra) {
        return { title: '¡Pago firmado!', body: `${name} ha firmado ${money(amount - extra)} + ${money(extra)} extra 🎉` };
      }
      return {
        title: '¡Pago firmado!',
        body: amount ? `${name} ha firmado un pago de ${money(amount)}. Ya está apuntado.` : `${name} ha firmado un pago. Ya está apuntado.`,
      };
    }
    case 'PAYMENT_NOTICE_SUBMITTED': {
      const paidOn = dateOf(p['paid_on']);
      const detail = amount ? `${money(amount)}${paidOn ? ` el ${formatDayMonth(paidOn)}` : ''}. ` : '';
      return { title: `${name} dice que te ha pagado`, body: `${detail}Revísalo y apúntalo.` };
    }
    case 'DAY_CANCELLATION_REQUESTED':
      return {
        title: 'Días cancelados por firmar',
        body: amount ? `Se te descuentan ${money(amount)}. Fírmalo cuando puedas.` : 'Fírmalo cuando puedas.',
      };
    case 'DAY_CANCELLATION_CONFIRMED':
      return {
        title: 'Días cancelados firmados',
        body: amount ? `${name} ha firmado. Se descuentan ${money(amount)}.` : `${name} ha firmado. Ya están descontados.`,
      };
    case 'DAY_CANCELLATION_ANNULLED':
      return { title: 'Se han anulado unos días cancelados', body: 'Entra para ver el motivo.' };
    case 'PAYMENT_NOTICE_DISMISSED':
      return { title: 'Tu aviso de pago no se ha apuntado', body: 'Entra para ver el motivo.' };
    case 'AGREEMENT_ENDED':
      return { title: 'El acuerdo ha terminado', body: '¡Gracias por todo! Entra para ver el resumen.' };
    case 'AGREEMENT_REOPENED':
      return { title: '¡Volvemos!', body: 'El acuerdo vuelve a estar en marcha.' };
  }
}

export function buildPushPayload(context: PushContext, unread?: number): PushPayload {
  const safeLink = isInternalPath(context.deepLink) ? context.deepLink : '/';
  const payload: PushPayload = { ...copyFor(context), url: safeLink, tag: `${context.type}:${context.id}` };
  if (typeof unread === 'number' && Number.isSafeInteger(unread) && unread >= 0) payload.badge = unread;
  return payload;
}
