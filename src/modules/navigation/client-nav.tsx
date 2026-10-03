'use client';

import { Bell, CalendarDays, CalendarRange, Home, Receipt, User } from 'lucide-react';
import { Sidebar, TabBar, type NavItem } from '@/shared/ui';

/**
 * Five places, the same five on the phone and on the desktop, mirroring the
 * OWNER's own bar: where I am, my weeks, what I have paid, what I have been
 * told, and me. `Pagos` earns a slot because "how did I pay for that, and did I
 * sign for it?" is a question the CLIENT used to have to ask the OWNER.
 */
const ITEMS: NavItem[] = [
  { href: '/cliente', label: 'Inicio', icon: Home },
  { href: '/cliente/semanas', label: 'Cuotas', icon: CalendarDays },
  { href: '/cliente/calendario', label: 'Calendario', icon: CalendarRange },
  { href: '/cliente/pagos', label: 'Pagos', icon: Receipt },
  { href: '/cliente/avisos', label: 'Avisos', icon: Bell },
  { href: '/cliente/perfil', label: 'Perfil', icon: User },
];

/** The phone keeps five: the calendar is one tap away from Inicio and Semanas. */
const MOBILE = ITEMS.filter((item) => item.href !== '/cliente/calendario');

function withBadge(items: NavItem[], unread: number): NavItem[] {
  return items.map((item) => (item.href === '/cliente/avisos' && unread > 0 ? { ...item, badge: unread } : item));
}

export function ClientSidebar({ displayName, unread }: { displayName: string; unread: number }) {
  return (
    <Sidebar
      items={withBadge(ITEMS, unread)}
      header={
        <div className="px-2.5 pb-4">
          <p className="text-sm font-semibold tracking-tight">Anotador</p>
          <p className="text-xs text-muted">{displayName}</p>
        </div>
      }
    />
  );
}

export function ClientTabBar({ unread }: { unread: number }) {
  return <TabBar items={withBadge(MOBILE, unread)} />;
}
