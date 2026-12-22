import { formatMoney, type Minor } from '@/shared/money';
import { cn } from './cn';

/**
 * A small chart kit, hand-rolled in SVG.
 *
 * No chart library: these are four shapes, they must theme with CSS variables,
 * and every kilobyte of client JavaScript here would be spent on decoration
 * (ADR-013, §109). Each chart also renders the same numbers as a table for
 * screen readers, so the information never depends on the drawing.
 */

export interface SeriesPoint {
  label: string;
  primary: Minor;
  secondary?: Minor;
}

function niceMax(value: number): number {
  if (value <= 0) return 1;
  const magnitude = 10 ** Math.floor(Math.log10(value));
  return Math.ceil(value / magnitude) * magnitude;
}

/** Two bars per period: what was generated and what was actually collected. */
export function ComparisonBars({
  points,
  primaryLabel,
  secondaryLabel,
  className,
  caption,
}: {
  points: SeriesPoint[];
  primaryLabel: string;
  secondaryLabel: string;
  caption: string;
  className?: string;
}) {
  if (points.length === 0) {
    return <p className="py-6 text-center text-sm text-muted">No hay datos en este periodo.</p>;
  }

  const max = niceMax(Math.max(...points.flatMap((point) => [point.primary, point.secondary ?? 0])));
  // Con pocos periodos cabe el importe encima de cada barra; con muchos queda en el `title` y en la tabla.
  const showAmounts = points.length <= 6;
  const bar = (amount: Minor, tone: string) => (
    <div className="flex h-full max-w-12 flex-1 flex-col justify-end">
      {showAmounts ? (
        <span className="mb-1 self-center whitespace-nowrap text-xs tabular text-muted">{formatMoney(amount)}</span>
      ) : null}
      <div
        className={cn('min-h-0.5 rounded-t-sm transition-[height] duration-300', tone)}
        style={{ height: `${(amount / max) * (showAmounts ? 85 : 100)}%` }}
      />
    </div>
  );

  return (
    <figure className={cn('space-y-2', className)}>
      <div className="flex items-center gap-4 text-xs text-muted">
        <span className="flex items-center gap-1.5">
          <span aria-hidden className="size-2.5 rounded-xs bg-accent" />
          {primaryLabel}
        </span>
        <span className="flex items-center gap-1.5">
          <span aria-hidden className="size-2.5 rounded-xs bg-positive" />
          {secondaryLabel}
        </span>
      </div>

      {/* HTML y CSS: las barras ocupan el ancho que haya y el texto nunca se deforma. */}
      <div className="overflow-x-auto" role="img" aria-label={caption}>
        <div className="flex h-48 min-w-full gap-3 border-b border-border">
          {points.map((point) => (
            <div
              key={point.label}
              className="flex h-full min-w-10 flex-1 items-end justify-center gap-1.5 pt-1"
              title={`${point.label}: ${primaryLabel} ${formatMoney(point.primary)} · ${secondaryLabel} ${formatMoney(point.secondary ?? 0)}`}
            >
              {bar(point.primary, 'bg-accent')}
              {point.secondary !== undefined ? bar(point.secondary, 'bg-positive') : null}
            </div>
          ))}
        </div>
        <div className="flex min-w-full gap-3 pt-1.5">
          {points.map((point) => (
            <span key={point.label} className="min-w-10 flex-1 text-center text-sm text-muted">
              {point.label}
            </span>
          ))}
        </div>
      </div>

      <figcaption className="sr-only">
        <table>
          <caption>{caption}</caption>
          <thead>
            <tr>
              <th scope="col">Periodo</th>
              <th scope="col">{primaryLabel}</th>
              <th scope="col">{secondaryLabel}</th>
            </tr>
          </thead>
          <tbody>
            {points.map((point) => (
              <tr key={point.label}>
                <th scope="row">{point.label}</th>
                <td>{formatMoney(point.primary)}</td>
                <td>{formatMoney(point.secondary ?? 0)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </figcaption>
    </figure>
  );
}

export interface BreakdownItem {
  id: string;
  label: string;
  amount: Minor;
}

/** Horizontal bars: how a total splits, biggest first. */
export function BreakdownBars({
  items,
  caption,
  emptyMessage = 'No hay datos en este periodo.',
  className,
}: {
  items: BreakdownItem[];
  caption: string;
  emptyMessage?: string;
  className?: string;
}) {
  if (items.length === 0) {
    return <p className="py-6 text-center text-sm text-muted">{emptyMessage}</p>;
  }

  const total = items.reduce((sum, item) => sum + item.amount, 0);
  const max = Math.max(...items.map((item) => item.amount), 1);

  return (
    <ul className={cn('space-y-2.5', className)} aria-label={caption}>
      {items.map((item) => {
        const share = total > 0 ? Math.round((item.amount / total) * 100) : 0;
        return (
          <li key={item.id} className="space-y-1">
            <div className="flex items-baseline justify-between gap-3 text-sm">
              <span className="truncate">{item.label}</span>
              <span className="shrink-0 tabular font-medium">
                {formatMoney(item.amount)}
                <span className="pl-1.5 text-xs font-normal text-muted">{share}%</span>
              </span>
            </div>
            <div className="h-1.5 w-full overflow-hidden rounded-full bg-surface-muted">
              <div
                className="h-full rounded-full bg-accent"
                style={{ width: `${Math.max((item.amount / max) * 100, 2)}%` }}
              />
            </div>
          </li>
        );
      })}
    </ul>
  );
}

/** A single trend line: net position month by month. */
export function TrendLine({
  points,
  caption,
  className,
}: {
  points: Array<{ label: string; value: number }>;
  caption: string;
  className?: string;
}) {
  if (points.length < 2) {
    return <p className="py-6 text-center text-sm text-muted">Necesitamos al menos dos meses para el gráfico.</p>;
  }

  const width = 300;
  const height = 120;
  const values = points.map((point) => point.value);
  const max = Math.max(...values, 0);
  const min = Math.min(...values, 0);
  const range = max - min || 1;

  const coordinates = points.map((point, index) => {
    const x = (index / (points.length - 1)) * (width - 8) + 4;
    const y = height - 20 - ((point.value - min) / range) * (height - 34);
    return { x, y, ...point };
  });

  const path = coordinates.map((point, index) => `${index === 0 ? 'M' : 'L'}${point.x},${point.y}`).join(' ');
  const zeroY = height - 20 - ((0 - min) / range) * (height - 34);

  return (
    <figure className={cn('space-y-2', className)}>
      <svg viewBox={`0 0 ${width} ${height}`} className="h-32 w-full" role="img" aria-label={caption}>
        <line x1={0} x2={width} y1={zeroY} y2={zeroY} stroke="var(--border-strong)" strokeWidth={1} strokeDasharray="3 3" />
        <path d={path} fill="none" stroke="var(--accent)" strokeWidth={2} strokeLinejoin="round" strokeLinecap="round" />
        {coordinates.map((point) => (
          <g key={point.label}>
            <circle cx={point.x} cy={point.y} r={3} fill="var(--accent)" />
            <text x={point.x} y={height - 4} textAnchor="middle" fontSize={9} fill="var(--muted)">
              {point.label}
            </text>
          </g>
        ))}
      </svg>

      <figcaption className="sr-only">
        <table>
          <caption>{caption}</caption>
          <tbody>
            {points.map((point) => (
              <tr key={point.label}>
                <th scope="row">{point.label}</th>
                <td>{formatMoney(point.value)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </figcaption>
    </figure>
  );
}
