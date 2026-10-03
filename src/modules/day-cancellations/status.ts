/**
 * The life of a ticket of days not charged (0059), derived in the database by
 * `app.day_cancellation_status` from its timestamps, never stored.
 *
 * - PENDING: written by the OWNER, waiting for the CLIENT's signature; it
 *   changes nothing yet.
 * - CONFIRMED: signed; the installments it names owe less.
 * - WITHDRAWN: the OWNER took it back before it was signed.
 * - EXPIRED: nobody signed it in time.
 * - ANNULLED: signed, and later undone by the OWNER with a reason; the
 *   installments owe again what it took off.
 */
/** Days a ticket waits for the CLIENT's signature before it expires. */
export const DAY_CANCELLATION_EXPIRY_DAYS = 14;

export type DayCancellationStatus = 'PENDING' | 'CONFIRMED' | 'WITHDRAWN' | 'EXPIRED' | 'ANNULLED';

export const DAY_CANCELLATION_STATUS_LABELS: Record<DayCancellationStatus, string> = {
  PENDING: 'Pendiente de firma',
  CONFIRMED: 'Firmado',
  WITHDRAWN: 'Retirado',
  EXPIRED: 'Caducado',
  ANNULLED: 'Anulado',
};

export const DAY_CANCELLATION_STATUS_TONES: Record<DayCancellationStatus, 'warning' | 'positive' | 'neutral' | 'danger'> = {
  PENDING: 'warning',
  CONFIRMED: 'positive',
  WITHDRAWN: 'neutral',
  EXPIRED: 'neutral',
  ANNULLED: 'danger',
};
