'use client';

import { useActionState, useEffect } from 'react';
import {
  Ban,
  Bell,
  CalendarCheck,
  CalendarClock,
  CalendarX2,
  Flag,
  Megaphone,
  RotateCcw,
  CheckCheck,
  FileText,
  MessageCircle,
  PenLine,
  Receipt,
  TriangleAlert,
} from 'lucide-react';
import { toast } from 'sonner';
import type { Role } from '@/shared/auth/types';
import { formatMonthTitle, formatRelative, formatShortDate, formatWeekRange, isDateOnly } from '@/shared/dates';
import { formatMoney } from '@/shared/money';
import { Button, EmptyState, List, cn } from '@/shared/ui';
import { markAllNotificationsReadAction, markNotificationReadAction } from '../actions';
import { deepLinkFor } from '../deep-link';
import type { NotificationItem } from '../queries';

const CONFIG: Record<string, { icon: typeof Bell; title: string }> = {
  WEEK_PUBLISHED: { icon: FileText, title: 'Ya tienes tu cuota nueva' },
  WEEK_UPDATED: { icon: FileText, title: 'Tu cuota se ha actualizado' },
  WEEK_UNPUBLISHED: { icon: Ban, title: 'Se ha retirado una cuota' },
  WEEK_UNPUBLISHED_REMINDER: { icon: TriangleAlert, title: 'Cuota sin publicar' },
  PAYMENT_RECORDED: { icon: Receipt, title: 'Pago registrado' },
  PAYMENT_OVERDUE: { icon: TriangleAlert, title: 'Cuota sin cobrar' },
  // El mismo hecho, contado a cada lado: el OWNER cobra, el CLIENTE paga.
  INSTALLMENT_OVERDUE: { icon: TriangleAlert, title: 'Se te ha pasado la cuota' },
  COMMENT_CREATED: { icon: MessageCircle, title: 'Nuevo comentario' },
  REACTION_CREATED: { icon: MessageCircle, title: 'Nueva reacción' },
  TWITCH_EXPECTED: { icon: CalendarClock, title: 'Ingreso previsto' },
  MONTH_CLOSE_READY: { icon: FileText, title: 'Puedes cerrar el mes' },
  PAYMENT_CONFIRMATION_REQUESTED: { icon: PenLine, title: 'Tienes un pago por firmar' },
  PAYMENT_CONFIRMED: { icon: CheckCheck, title: '¡Pago firmado!' },
  PAYMENT_CONFIRMATION_REVOKED: { icon: Ban, title: 'Se ha retirado una confirmación' },
  CONFIRMATION_LINK_REQUESTED: { icon: PenLine, title: 'Tu cliente pide un enlace de confirmación nuevo' },
  DAY_CANCELLATION_REQUESTED: { icon: CalendarX2, title: 'Días cancelados por firmar' },
  DAY_CANCELLATION_CONFIRMED: { icon: CheckCheck, title: 'Días cancelados firmados' },
  DAY_CANCELLATION_ANNULLED: { icon: Ban, title: 'Se han anulado unos días cancelados' },
  INSTALLMENT_DUE_SOON: { icon: CalendarClock, title: 'Mañana es día de pago' },
  // 0064: el mismo día a los dos lados; el detalle dice cuánto.
  PAYMENT_DAY: { icon: CalendarCheck, title: '¡Hoy es día de pago!' },
  PAYMENT_NOTICE_SUBMITTED: { icon: Megaphone, title: 'Tu cliente dice que te ha pagado' },
  PAYMENT_NOTICE_DISMISSED: { icon: Ban, title: 'Tu aviso de pago no se ha apuntado' },
  AGREEMENT_ENDED: { icon: Flag, title: 'El acuerdo ha terminado' },
  AGREEMENT_REOPENED: { icon: RotateCcw, title: 'El acuerdo vuelve a estar en marcha' },
};

function describe(notification: NotificationItem): string | null {
  const payload = notification.payload ?? {};
  const startsOn = payload['starts_on'];
  const endsOn = payload['ends_on'];
  const amount = payload['amount_minor'] ?? payload['outstanding_minor'];
  const parts: string[] = [];

  // Days not charged name days, not an installment (0059).
  const noun = notification.type.startsWith('DAY_CANCELLATION') ? 'Días' : 'Cuota';

  if (isDateOnly(startsOn) && isDateOnly(endsOn)) {
    parts.push(`${noun} ${formatWeekRange({ starts_on: startsOn, ends_on: endsOn })}`);
  } else if (isDateOnly(startsOn)) {
    // Some payloads carry only the first day; an ISO date has no business on screen.
    parts.push(`Cuota del ${formatShortDate(startsOn)}`);
  } else if (typeof payload['month'] === 'string') {
    parts.push(formatMonthTitle(payload['month']));
  } else if (typeof payload['source'] === 'string') {
    parts.push(String(payload['source']));
  }
  if (typeof payload['reason'] === 'string' && payload['reason'].trim()) parts.push(`«${payload['reason'].trim()}»`);
  if (typeof amount === 'number' && amount > 0) parts.push(formatMoney(amount));
  return parts.length ? parts.join(' · ') : null;
}

/**
 * The inbox. Each row is two separate controls: a link that opens what the
 * notification is about, and a button that marks it read. They used to be
 * nested (a form inside a link), which is invalid HTML and made "Leído"
 * navigate as well.
 */
export function NotificationList({
  notifications,
  returnPath,
  role,
}: {
  notifications: NotificationItem[];
  returnPath: string;
  role: Role;
}) {
  const [readState, markRead] = useActionState(markNotificationReadAction, { status: 'idle' as const });
  const [allState, markAll] = useActionState(markAllNotificationsReadAction, { status: 'idle' as const });

  useEffect(() => {
    if (readState.status === 'error') toast.error(readState.message);
  }, [readState]);

  useEffect(() => {
    if (allState.status === 'success') toast.success('Todo marcado como leído');
    if (allState.status === 'error') toast.error(allState.message);
  }, [allState]);

  const unread = notifications.filter((notification) => !notification.read_at).length;

  if (notifications.length === 0) {
    return (
      <List>
        <EmptyState
          icon={<Bell />}
          title="No tienes ningún aviso."
          description="Aquí aparecerán las cuotas publicadas, los pagos y los comentarios."
        />
      </List>
    );
  }

  return (
    <div className="space-y-3">
      {unread > 0 ? (
        <form action={markAll} className="flex justify-end">
          <input type="hidden" name="returnPath" value={returnPath} />
          <Button type="submit" variant="ghost" size="sm">
            <CheckCheck aria-hidden />
            Marcar todo como leído
          </Button>
        </form>
      ) : null}

      <List>
        {notifications.map((notification) => {
          const config = CONFIG[notification.type] ?? { icon: Bell, title: notification.type };
          const Icon = config.icon;
          const detail = describe(notification);
          const isUnread = !notification.read_at;
          const href = deepLinkFor(notification.deep_link, role);

          const body = (
            <>
              <Icon aria-hidden className="mt-0.5 size-[18px] shrink-0 text-muted" />
              <div className="min-w-0 flex-1">
                <p className="text-sm font-medium text-text">
                  {config.title}
                  {isUnread ? (
                    <span
                      className="ml-2 inline-block size-1.5 rounded-full bg-accent align-middle"
                      aria-label="Sin leer"
                    />
                  ) : null}
                </p>
                {detail ? <p className="truncate text-xs text-muted">{detail}</p> : null}
                <time dateTime={notification.created_at} suppressHydrationWarning className="text-xs text-faint">
                  {formatRelative(notification.created_at)}
                </time>
              </div>
            </>
          );

          return (
            <div
              key={notification.id}
              className={cn('flex items-start gap-3 px-4 py-3', isUnread && 'bg-accent-soft/40')}
              data-testid="notification"
            >
              {href ? (
                // A plain link through `/api/avisos/:id`, which marks it read and
                // redirects: opening a notice is reading it.
                <a
                  href={`/api/avisos/${notification.id}`}
                  className="-m-1 flex min-w-0 flex-1 items-start gap-3 rounded-sm p-1 transition-colors hover:bg-surface-muted"
                  data-testid="notification-link"
                  data-target={href}
                >
                  {body}
                </a>
              ) : (
                <div className="flex min-w-0 flex-1 items-start gap-3">{body}</div>
              )}
              {isUnread ? (
                <form action={markRead} className="shrink-0 self-center">
                  <input type="hidden" name="notificationId" value={notification.id} />
                  <input type="hidden" name="returnPath" value={returnPath} />
                  <Button type="submit" variant="ghost" size="sm" aria-label="Marcar como leído">
                    Leído
                  </Button>
                </form>
              ) : null}
            </div>
          );
        })}
      </List>
    </div>
  );
}
