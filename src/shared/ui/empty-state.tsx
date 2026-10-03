import { cn } from './cn';

interface EmptyStateProps {
  /** A full sentence in Spanish, never "No data" (§158). */
  title: string;
  description?: string;
  action?: React.ReactNode;
  icon?: React.ReactNode;
  className?: string;
}

export function EmptyState({ title, description, action, icon, className }: EmptyStateProps) {
  return (
    <div className={cn('flex flex-col items-center gap-3 px-6 py-12 text-center', className)}>
      {icon ? <div className="text-faint [&_svg]:size-7">{icon}</div> : null}
      <div className="space-y-1">
        <p className="text-sm font-medium text-text">{title}</p>
        {description ? <p className="mx-auto max-w-[38ch] text-sm text-muted">{description}</p> : null}
      </div>
      {action}
    </div>
  );
}
