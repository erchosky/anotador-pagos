import { cn } from './cn';

/**
 * The primary action of a long form, always reachable on a phone: fixed just
 * above the tab bar (and its safe area), in the flow on a desktop. The page
 * that uses it adds `pb-action-bar` so the last field never hides behind it.
 */
export function StickyActionBar({ children, className }: { children: React.ReactNode; className?: string }) {
  return (
    <div
      className={cn(
        'fixed inset-x-0 bottom-tabbar z-30 border-t border-border bg-surface/95 px-4 py-3 backdrop-blur desk:static desk:border-0 desk:bg-transparent desk:p-0 desk:backdrop-blur-none',
        className,
      )}
    >
      <div className="mx-auto w-full max-w-5xl desk:max-w-none">{children}</div>
    </div>
  );
}
