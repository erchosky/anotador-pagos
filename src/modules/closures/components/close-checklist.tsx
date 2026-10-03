import Link from 'next/link';
import { CircleCheck, OctagonX, TriangleAlert } from 'lucide-react';
import { Card, CardContent, Money, cn } from '@/shared/ui';
import type { AppRoute } from '@/shared/ui/routes';
import type { CloseChecklist } from '../queries';

const ROUTES: Record<string, string> = {
  weeks_outstanding: '/semanas?solo=pendientes',
  weeks_unpublished: '/semanas',
  payments_unallocated: '/pagos?filtro=sin-asignar',
  confirmations_pending: '/pagos',
};

/**
 * What stands between a month and its closure (§31). Blockers stop the close;
 * warnings are shown, each with a link to where it is fixed, and do not.
 */
export function CloseChecklistView({ checklist, month }: { checklist: CloseChecklist; month: string }) {
  const blockers = checklist.items.filter((item) => item.severity === 'blocker');
  const warnings = checklist.items.filter((item) => item.severity === 'warning');

  return (
    <Card data-testid="close-checklist">
      <CardContent className="space-y-3">
        <div className="flex items-center gap-2">
          {blockers.length > 0 ? (
            <OctagonX aria-hidden className="size-5 text-danger" />
          ) : warnings.length > 0 ? (
            <TriangleAlert aria-hidden className="size-5 text-warning" />
          ) : (
            <CircleCheck aria-hidden className="size-5 text-positive" />
          )}
          <p className="text-sm font-semibold">
            {blockers.length > 0
              ? 'Este mes todavía no se puede cerrar'
              : warnings.length > 0
                ? `Listo para cerrar, con ${warnings.length} ${warnings.length === 1 ? 'aviso' : 'avisos'}`
                : 'Todo en orden: listo para cerrar'}
          </p>
        </div>

        {checklist.items.length > 0 ? (
          <ul className="divide-y divide-border">
            {checklist.items.map((item) => {
              const href = ROUTES[item.code];
              const body = (
                <>
                  <span className={cn('mt-0.5 shrink-0 rounded-full px-1.5 py-0.5 text-2xs font-semibold uppercase', item.severity === 'blocker' ? 'bg-danger-soft text-danger' : 'bg-warning-soft text-warning')}>
                    {item.severity === 'blocker' ? 'Bloquea' : 'Aviso'}
                  </span>
                  <span className="min-w-0 flex-1 text-sm">
                    {item.message}
                    {item.amount_minor ? (
                      <>
                        {' '}
                        (<Money value={item.amount_minor} />)
                      </>
                    ) : null}
                  </span>
                </>
              );
              return (
                <li key={item.code} className="py-2">
                  {href ? (
                    <Link href={(href.includes('?') ? `${href}&mes=${month}` : `${href}?mes=${month}`) as AppRoute} className="flex items-start gap-2 hover:underline">
                      {body}
                    </Link>
                  ) : (
                    <div className="flex items-start gap-2">{body}</div>
                  )}
                </li>
              );
            })}
          </ul>
        ) : null}
      </CardContent>
    </Card>
  );
}
