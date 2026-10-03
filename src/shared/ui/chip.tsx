import Link, { type LinkProps } from 'next/link';
import { cn } from './cn';

/**
 * One filter chip for the whole application: a link when it changes the URL,
 * a button when it changes local state. 36 px tall so a thumb finds it, with
 * an optional count that stays legible when selected.
 */
const base =
  'inline-flex h-11 desk:h-9 shrink-0 items-center gap-1.5 whitespace-nowrap rounded-full px-3.5 text-sm font-medium transition-colors';
const tones = {
  selected: 'bg-accent text-accent-contrast',
  idle: 'border border-border bg-surface text-muted hover:bg-surface-muted hover:text-text',
  warning: 'bg-warning-soft text-warning hover:opacity-90',
  warningSelected: 'bg-warning text-accent-contrast',
} as const;

function Count({ value, selected }: { value: number; selected: boolean }) {
  return <span className={cn('tabular text-xs', selected ? 'opacity-80' : 'text-faint')}>{value}</span>;
}

export function Chip<TRoute>({
  href,
  selected = false,
  tone = 'default',
  count,
  onClick,
  role,
  className,
  children,
  ...rest
}: {
  href?: LinkProps<TRoute>['href'];
  selected?: boolean;
  tone?: 'default' | 'warning';
  count?: number;
  onClick?: () => void;
  /** `radio` inside a `radiogroup`: the choice is one of a set, not a toggle. */
  role?: 'radio';
  className?: string;
  children: React.ReactNode;
} & Omit<React.HTMLAttributes<HTMLElement>, 'onClick' | 'role'>) {
  const classes = cn(
    base,
    tone === 'warning' ? (selected ? tones.warningSelected : tones.warning) : selected ? tones.selected : tones.idle,
    className,
  );
  const content = (
    <>
      {children}
      {count !== undefined ? <Count value={count} selected={selected} /> : null}
    </>
  );
  if (href) {
    return (
      <Link href={href} aria-current={selected ? 'page' : undefined} className={classes} {...rest}>
        {content}
      </Link>
    );
  }
  return (
    <button
      type="button"
      role={role}
      aria-pressed={role ? undefined : selected}
      aria-checked={role ? selected : undefined}
      onClick={onClick}
      className={classes}
      {...rest}
    >
      {content}
    </button>
  );
}

/**
 * A strip of chips. By default it scrolls sideways on a phone, which suits a
 * long list of filters; `wrap` makes it wrap instead, for a short set of
 * choices where every option has to be visible at once.
 */
export function ChipRow({ wrap = false, className, ...props }: React.HTMLAttributes<HTMLDivElement> & { wrap?: boolean }) {
  return (
    <div
      className={cn(
        'flex gap-1.5',
        // `relative` keeps an absolutely positioned descendant (a visually
        // hidden label, say) inside the scroller instead of pushing the page
        // sideways; `min-w-0` stops the chips' own width from widening a grid
        // or flex parent that would otherwise size itself to their content.
        wrap ? 'flex-wrap' : 'relative -mx-4 min-w-0 overflow-x-auto px-4 pb-1 md:mx-0 md:flex-wrap md:px-0',
        className,
      )}
      {...props}
    />
  );
}
