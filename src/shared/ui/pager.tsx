import Link from 'next/link';
import { ChevronRight } from 'lucide-react';
import { Button } from './button';
import type { AppRoute } from './routes';

/**
 * Keyset pagination: "siguiente" carries the cursor of the last row shown and
 * every filter of the page, so page two is page two of the same question.
 * There is no "anterior": the browser's back button already is.
 */
export function Pager({
  shown,
  total,
  nextHref,
  noun,
}: {
  shown: number;
  total: number;
  nextHref: string | null;
  noun: string;
}) {
  if (total === 0) return null;
  return (
    <nav aria-label="Paginación" className="flex items-center justify-between gap-3 pt-3 text-sm text-muted">
      <span className="tabular">
        {shown} de {total} {noun}
      </span>
      {nextHref ? (
        <Button asChild variant="secondary" size="sm">
          <Link href={nextHref as AppRoute} rel="next" prefetch={false}>
            Siguientes
            <ChevronRight aria-hidden />
          </Link>
        </Button>
      ) : null}
    </nav>
  );
}
