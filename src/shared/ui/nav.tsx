'use client';

import Link, { useLinkStatus } from 'next/link';
import { usePathname } from 'next/navigation';
import type { AppRoute } from './routes';
import { cn } from './cn';

export interface NavItem {
  href: AppRoute;
  label: string;
  icon: React.ComponentType<{ className?: string; 'aria-hidden'?: boolean }>;
  badge?: number;
}

/** A thin line under the tab while its page is on its way: the tap was heard. */
function PendingLine() {
  const { pending } = useLinkStatus();
  return (
    <span
      aria-hidden
      className={cn(
        'absolute inset-x-4 bottom-1 h-0.5 rounded-full bg-accent transition-opacity duration-200',
        pending ? 'opacity-100 animate-pulse' : 'opacity-0',
      )}
    />
  );
}

function SidebarPending() {
  const { pending } = useLinkStatus();
  return pending ? <span aria-hidden className="size-1.5 animate-pulse rounded-full bg-accent" /> : null;
}

function isActive(pathname: string, href: string): boolean {
  return href === '/panel' || href === '/cliente' ? pathname === href : pathname.startsWith(href);
}

/** Bottom tab bar: the primary navigation on a phone (§153, §154). */
export function TabBar({ items }: { items: NavItem[] }) {
  const pathname = usePathname();

  return (
    <nav
      aria-label="Navegación principal"
      className="fixed inset-x-0 bottom-0 z-40 border-t border-border bg-surface/95 pb-safe backdrop-blur desk:hidden"
    >
      <ul className="mx-auto flex max-w-lg">
        {items.map((item) => {
          const active = isActive(pathname, item.href);
          const Icon = item.icon;
          return (
            <li key={item.href} className="min-w-0 flex-1">
              <Link
                href={item.href}
                aria-current={active ? 'page' : undefined}
                className={cn(
                  'relative flex h-14 flex-col items-center justify-center gap-0.5 text-2xs font-medium',
                  active ? 'text-accent' : 'text-muted',
                )}
              >
                <Icon aria-hidden className="size-[22px]" />
                {item.label}
                <PendingLine />
                {item.badge ? (
                  <span className="absolute right-1/2 top-2 translate-x-3 rounded-full bg-accent px-1.5 text-2xs font-semibold text-accent-contrast">
                    {item.badge > 9 ? '9+' : item.badge}
                  </span>
                ) : null}
              </Link>
            </li>
          );
        })}
      </ul>
    </nav>
  );
}

/**
 * Sidebar: the same primary places as the tab bar, plus a quieter group at the
 * bottom for what is not part of the daily loop (§155).
 */
export function Sidebar({
  items,
  secondaryItems = [],
  header,
}: {
  items: NavItem[];
  secondaryItems?: NavItem[];
  header?: React.ReactNode;
}) {
  const pathname = usePathname();

  const renderItem = (item: NavItem) => {
    const active = isActive(pathname, item.href);
    const Icon = item.icon;
    return (
      <li key={item.href}>
        <Link
          href={item.href}
          aria-current={active ? 'page' : undefined}
          className={cn(
            'relative flex h-9 items-center gap-2.5 rounded-sm px-2.5 text-sm font-medium',
            active ? 'bg-accent-soft text-accent' : 'text-muted hover:bg-surface-muted hover:text-text',
          )}
        >
          <Icon aria-hidden className="size-4" />
          <span className="flex-1">{item.label}</span>
          <SidebarPending />
          {item.badge ? (
            <span className="rounded-full bg-accent px-1.5 text-2xs font-semibold text-accent-contrast">
              {item.badge > 9 ? '9+' : item.badge}
            </span>
          ) : null}
        </Link>
      </li>
    );
  };

  return (
    /* Sticky and viewport-tall: left to stretch with the page, the bottom
       group ends up below the fold on any long screen. */
    <nav
      aria-label="Navegación principal"
      className="sticky top-0 hidden h-dvh w-[232px] shrink-0 flex-col gap-1 overflow-y-auto border-r border-border bg-surface px-3 py-4 desk:flex"
    >
      {header}
      <ul className="space-y-0.5">{items.map(renderItem)}</ul>

      {secondaryItems.length > 0 ? (
        <ul className="mt-auto space-y-0.5 border-t border-border pt-3">{secondaryItems.map(renderItem)}</ul>
      ) : null}
    </nav>
  );
}
