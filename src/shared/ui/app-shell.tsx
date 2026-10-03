import Link, { type LinkProps } from 'next/link';
import { cn } from './cn';

/**
 * How wide a screen may get on a desktop (§24). A form has no business being
 * 1 400 px wide; a dashboard or a table has no business being 768 px wide.
 */
export type PageWidth = 'narrow' | 'reading' | 'default' | 'wide' | 'full';

const WIDTHS: Record<PageWidth, string> = {
  narrow: 'max-w-xl', // forms
  reading: 'max-w-2xl', // the editor, a signed statement
  default: 'max-w-3xl', // details
  wide: 'max-w-5xl', // lists and tables
  full: 'max-w-[1400px]', // dashboards, the calendar
};

/** Page container: mobile-first, comfortable on desktop, never edge-to-edge text. */
export function PageContainer({
  className,
  width = 'default',
  ...props
}: React.HTMLAttributes<HTMLDivElement> & { width?: PageWidth }) {
  return (
    <div className={cn('mx-auto w-full px-4 pb-24 pt-4 md:px-6 desk:pb-10 lg:px-8', WIDTHS[width], className)} {...props} />
  );
}

export function PageHeader({
  title,
  description,
  actions,
  className,
}: {
  title: string;
  description?: string;
  actions?: React.ReactNode;
  className?: string;
}) {
  return (
    // The actions wrap under the title when both do not fit beside it, instead
    // of squeezing the description into a column of single words.
    <header className={cn('flex flex-wrap items-start justify-between gap-3 pb-4', className)}>
      <div className="min-w-0 flex-[1_1_14rem] space-y-0.5">
        <h1 className="text-xl font-semibold tracking-tight [overflow-wrap:anywhere]">{title}</h1>
        {description ? <p className="text-sm text-muted">{description}</p> : null}
      </div>
      {actions ? <div className="flex flex-wrap items-center gap-2">{actions}</div> : null}
    </header>
  );
}

export function Section({
  title,
  action,
  children,
  className,
  id,
}: {
  title?: string;
  action?: React.ReactNode;
  children: React.ReactNode;
  className?: string;
  /** An anchor another screen can link to, e.g. `/pagos/x#confirmacion`. */
  id?: string;
}) {
  return (
    <section id={id} className={cn('space-y-2 pt-6 first:pt-0', className)}>
      {title ? (
        <div className="flex flex-wrap items-center justify-between gap-x-2 gap-y-1">
          <h2 className="text-sm font-semibold uppercase tracking-wide text-muted">{title}</h2>
          {action}
        </div>
      ) : null}
      {children}
    </section>
  );
}

/**
 * A flat row: the pattern used for every list of money on a phone (§273).
 *
 * Generic over the route so typed routes apply, dynamic segments included: a
 * link to a page that does not exist fails the build.
 */
export function Row<TRoute>({
  leading,
  title,
  subtitle,
  trailing,
  href,
  className,
}: {
  leading?: React.ReactNode;
  title: React.ReactNode;
  subtitle?: React.ReactNode;
  trailing?: React.ReactNode;
  href?: LinkProps<TRoute>['href'];
  className?: string;
}) {
  const content = (
    <>
      {leading ? <div className="shrink-0 text-muted [&_svg]:size-[18px]">{leading}</div> : null}
      <div className="min-w-0 flex-1">
        <div className="truncate text-sm font-medium text-text">{title}</div>
        {subtitle ? <div className="truncate text-xs text-muted">{subtitle}</div> : null}
      </div>
      {trailing ? <div className="shrink-0 text-right">{trailing}</div> : null}
    </>
  );

  const classes = cn(
    'flex items-center gap-3 px-4 py-3',
    href && 'transition-colors hover:bg-surface-muted',
    className,
  );

  if (href) {
    // `Link`, not `<a>`: rows are the main way to move around on a phone, and a
    // full document request for each one is a visible stutter.
    return (
      <Link href={href} className={classes}>
        {content}
      </Link>
    );
  }
  return <div className={classes}>{content}</div>;
}

export function List({ className, ...props }: React.HTMLAttributes<HTMLDivElement>) {
  return (
    <div
      className={cn(
        'divide-y divide-border overflow-hidden rounded-lg border border-border bg-surface',
        className,
      )}
      {...props}
    />
  );
}
