'use client';

import { useState } from 'react';
import Link from 'next/link';
import * as Dialog from '@radix-ui/react-dialog';
import { Coins, Plus, Receipt, X } from 'lucide-react';
import { Button } from '@/shared/ui';
import type { AppRoute } from '@/shared/ui/routes';

/**
 * What the OWNER records over and over, one tap away (§156). "Registrar
 * ingreso" is gone from here on purpose: the OWNER's other income is out of
 * the active flow (0038), and the client's payments are registered as payments.
 * «Transferir entre cuentas» is gone too (2026-09-26): nobody moves money
 * between accounts here.
 */
const ACTIONS: Array<{ href: AppRoute; label: string; icon: typeof Receipt }> = [
  { href: '/pagos/nuevo', label: 'Registrar pago', icon: Receipt },
  { href: '/finanzas/gastos/nuevo', label: 'Registrar gasto', icon: Coins },
];

export function QuickActions() {
  const [open, setOpen] = useState(false);

  return (
    <Dialog.Root open={open} onOpenChange={setOpen}>
      <Dialog.Trigger asChild>
        <Button size="sm">
          <Plus aria-hidden />
          Registrar
        </Button>
      </Dialog.Trigger>
      <Dialog.Portal>
        <Dialog.Overlay className="fixed inset-0 z-50 bg-black/40" />
        <Dialog.Content
          aria-describedby={undefined}
          className="fixed inset-x-0 bottom-0 z-50 w-full rounded-t-lg border border-border bg-surface p-2 pb-safe shadow-high focus:outline-none sm:inset-auto sm:left-1/2 sm:top-1/2 sm:max-w-sm sm:-translate-x-1/2 sm:-translate-y-1/2 sm:rounded-lg"
        >
          <div className="flex items-center justify-between px-3 py-2">
            <Dialog.Title className="text-sm font-semibold">Registrar</Dialog.Title>
            <Dialog.Close asChild>
              <button type="button" aria-label="Cerrar" className="rounded-xs p-1 text-muted hover:text-text">
                <X aria-hidden className="size-4" />
              </button>
            </Dialog.Close>
          </div>
          <ul>
            {ACTIONS.map((action) => {
              const Icon = action.icon;
              return (
                <li key={action.href}>
                  <Link
                    href={action.href}
                    onClick={() => setOpen(false)}
                    className="flex items-center gap-3 rounded-sm px-3 py-3 text-sm font-medium hover:bg-surface-muted"
                  >
                    <Icon aria-hidden className="size-[18px] text-muted" />
                    {action.label}
                  </Link>
                </li>
              );
            })}
          </ul>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
