import { formatMoney, type Minor, type FormatMoneyOptions } from '@/shared/money';
import { cn } from './cn';

interface MoneyProps extends FormatMoneyOptions {
  value: Minor;
  className?: string;
  /** Colours positive green and negative red. Off by default: most amounts are neutral. */
  colored?: boolean;
}

/** Money is always tabular so columns line up and the eye can compare them. */
export function Money({ value, className, colored = false, ...options }: MoneyProps) {
  return (
    <span
      className={cn(
        'tabular',
        colored && value > 0 && 'text-positive',
        colored && value < 0 && 'text-danger',
        className,
      )}
    >
      {formatMoney(value, options)}
    </span>
  );
}
