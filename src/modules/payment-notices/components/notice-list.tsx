import { Megaphone } from 'lucide-react';
import { formatCompactDate } from '@/shared/dates';
import { Badge, List, Money, Row } from '@/shared/ui';
import type { PaymentNotice } from '../queries';

const STATUS: Record<PaymentNotice['status'], { label: string; tone: 'warning' | 'positive' | 'neutral' }> = {
  OPEN: { label: 'Pendiente de registrar', tone: 'warning' },
  RESOLVED: { label: 'Registrado', tone: 'positive' },
  DISMISSED: { label: 'Descartado', tone: 'neutral' },
};

/** The CLIENT's own notices and what became of each. */
export function NoticeList({ notices }: { notices: PaymentNotice[] }) {
  return (
    <List>
      {notices.map((notice) => (
        <Row
          key={notice.id}
          leading={<Megaphone aria-hidden />}
          title={<Money value={notice.amount_minor} />}
          subtitle={[
            formatCompactDate(notice.paid_on),
            notice.method,
            notice.status === 'DISMISSED' && notice.dismiss_reason ? `«${notice.dismiss_reason}»` : notice.note,
          ]
            .filter(Boolean)
            .join(' · ')}
          trailing={<Badge tone={STATUS[notice.status].tone}>{STATUS[notice.status].label}</Badge>}
          {...(notice.resolved_payment_id ? { href: `/cliente/pagos/${notice.resolved_payment_id}` as const } : {})}
        />
      ))}
    </List>
  );
}
