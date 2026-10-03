'use client';

import { Bell, CalendarDays, CalendarRange, FileText, Home, MoreHorizontal, Receipt, Settings, Wallet } from 'lucide-react';
import { Sidebar, TabBar, type NavItem } from '@/shared/ui';

/**
 * Navigation for an app used by one person.
 *
 * Five places, the same five on the phone and on the desktop: where I am now,
 * my weeks, what I have been paid, my money, and the reports. Everything else —
 * notifications, settings, the audit trail, the client preview — hangs off a
 * secondary group, because none of it belongs in a daily loop.
 *
 * It lives in a client component because the icons are components and cannot
 * cross the server/client boundary as props.
 */
const PRIMARY: NavItem[] = [
  { href: '/panel', label: 'Inicio', icon: Home },
  { href: '/semanas', label: 'Cuotas', icon: CalendarDays },
  { href: '/calendario', label: 'Calendario', icon: CalendarRange },
  { href: '/pagos', label: 'Pagos', icon: Receipt },
  { href: '/finanzas', label: 'Finanzas', icon: Wallet },
  { href: '/informes', label: 'Informes', icon: FileText },
];

/** The phone swaps the fifth slot for an overflow tab that carries the badge. */
const MOBILE: NavItem[] = [
  PRIMARY[0]!,
  PRIMARY[1]!,
  PRIMARY[3]!,
  PRIMARY[4]!,
  { href: '/mas', label: 'Más', icon: MoreHorizontal },
];

const SECONDARY: NavItem[] = [
  { href: '/mas', label: 'Avisos', icon: Bell },
  { href: '/ajustes', label: 'Ajustes', icon: Settings },
];

function withBadge(items: NavItem[], badge: number): NavItem[] {
  return items.map((item) => (item.href === '/mas' && badge > 0 ? { ...item, badge } : item));
}

export function OwnerSidebar({ displayName, unread }: { displayName: string; unread: number }) {
  return (
    <Sidebar
      items={PRIMARY}
      secondaryItems={withBadge(SECONDARY, unread)}
      header={
        <div className="px-2.5 pb-4">
          <p className="text-sm font-semibold tracking-tight">Anotador</p>
          <p className="text-xs text-muted">{displayName}</p>
        </div>
      }
    />
  );
}

export function OwnerTabBar({ unread }: { unread: number }) {
  return <TabBar items={withBadge(MOBILE, unread)} />;
}
