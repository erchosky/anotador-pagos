import { cn } from './cn';

/**
 * Where the actions with consequences live: always the last thing on a page,
 * visibly apart from the facts above it, with one sentence per action saying
 * what it does to the money. The buttons inside keep their own confirmation
 * dialogs; this only gives them a place that a habit cannot reach by accident.
 */
export function ActionZone({
  title = 'Acciones',
  description,
  children,
  className,
}: {
  title?: string;
  description?: string;
  children: React.ReactNode;
  className?: string;
}) {
  return (
    <section
      aria-label={title}
      className={cn('mt-8 rounded-lg border border-dashed border-border-strong bg-surface-muted/60 p-4', className)}
    >
      <h2 className="text-xs font-semibold uppercase tracking-wide text-muted">{title}</h2>
      {description ? <p className="mt-1 text-sm text-muted">{description}</p> : null}
      <div className="mt-3 space-y-3">{children}</div>
    </section>
  );
}
