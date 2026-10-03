import { cn } from './cn';

export function Skeleton({ className, ...props }: React.HTMLAttributes<HTMLDivElement>) {
  return <div aria-hidden className={cn('animate-pulse rounded-sm bg-surface-muted', className)} {...props} />;
}

/** Rows of a list: what a table or a `List` becomes while it loads. */
export function SkeletonList({ rows = 3 }: { rows?: number }) {
  return (
    <div className="space-y-2" aria-busy aria-label="Cargando">
      {Array.from({ length: rows }, (_, index) => (
        <Skeleton key={index} className="h-16 w-full rounded-lg" />
      ))}
    </div>
  );
}

/** A dashboard: a headline card, a timeline, then two lists. */
export function SkeletonDashboard() {
  return (
    <div className="space-y-4" aria-busy aria-label="Cargando">
      <Skeleton className="h-36 w-full rounded-lg" />
      <div className="grid grid-cols-4 gap-1.5">
        {Array.from({ length: 4 }, (_, index) => (
          <Skeleton key={index} className="h-20 rounded-md" />
        ))}
      </div>
      <Skeleton className="h-28 w-full rounded-lg" />
      <SkeletonList rows={3} />
    </div>
  );
}

/** A detail page: a big figure, a card of facts, then sections. */
export function SkeletonDetail() {
  return (
    <div className="space-y-4" aria-busy aria-label="Cargando">
      <div className="space-y-2 pb-2">
        <Skeleton className="h-4 w-20" />
        <Skeleton className="h-10 w-40" />
        <Skeleton className="h-4 w-56" />
      </div>
      <Skeleton className="h-24 w-full rounded-lg" />
      <Skeleton className="h-4 w-32" />
      <SkeletonList rows={2} />
      <Skeleton className="h-4 w-32" />
      <Skeleton className="h-32 w-full rounded-lg" />
    </div>
  );
}

/** A form: three fields and a button. */
export function SkeletonForm() {
  return (
    <div className="space-y-4" aria-busy aria-label="Cargando">
      <div className="space-y-4 rounded-lg border border-border p-4">
        {Array.from({ length: 3 }, (_, index) => (
          <div key={index} className="space-y-1.5">
            <Skeleton className="h-4 w-24" />
            <Skeleton className="h-11 w-full" />
          </div>
        ))}
      </div>
      <Skeleton className="h-12 w-full rounded-md" />
    </div>
  );
}
