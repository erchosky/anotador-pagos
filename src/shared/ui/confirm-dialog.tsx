'use client';

import * as Dialog from '@radix-ui/react-dialog';
import { TriangleAlert, X } from 'lucide-react';
import { Button, type ButtonProps } from './button';
import { cn } from './cn';

/**
 * A modal for a decision with consequences (§24.6).
 *
 * Replaces `window.confirm`: it names what is about to happen, says what it
 * will do to the money, and puts the dangerous button where a habit cannot
 * reach it by accident. Radix handles focus trapping, Escape and the overlay.
 *
 * `children` is the body of the dialog: a description, optionally a field for
 * a reason. The confirm button submits the surrounding form when `form` is
 * given, so the action stays a plain server action.
 */
export function ConfirmDialog({
  open,
  onOpenChange,
  title,
  description,
  children,
  confirmLabel,
  confirmVariant = 'danger',
  pending = false,
  onConfirm,
  form,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  title: string;
  description?: React.ReactNode;
  children?: React.ReactNode;
  confirmLabel: string;
  confirmVariant?: ButtonProps['variant'];
  pending?: boolean;
  onConfirm?: () => void;
  form?: string;
}) {
  return (
    <Dialog.Root open={open} onOpenChange={onOpenChange}>
      <Dialog.Portal>
        <Dialog.Overlay className="fixed inset-0 z-50 bg-black/40 backdrop-blur-[2px] data-[state=open]:animate-in data-[state=open]:fade-in" />
        <Dialog.Content
          className={cn(
            'fixed z-50 w-full bg-surface shadow-high focus:outline-none',
            // A sheet on the phone, a centred card on the desktop.
            'inset-x-0 bottom-0 rounded-t-lg p-5 pb-safe',
            'sm:inset-auto sm:left-1/2 sm:top-1/2 sm:max-w-md sm:-translate-x-1/2 sm:-translate-y-1/2 sm:rounded-lg sm:p-6',
          )}
        >
          <div className="flex items-start gap-3">
            {confirmVariant === 'danger' ? (
              <span className="mt-0.5 rounded-full bg-danger-soft p-2 text-danger">
                <TriangleAlert aria-hidden className="size-5" />
              </span>
            ) : null}
            <div className="min-w-0 flex-1 space-y-1">
              <Dialog.Title className="text-md font-semibold tracking-tight">{title}</Dialog.Title>
              {description ? (
                <Dialog.Description className="text-sm text-muted">{description}</Dialog.Description>
              ) : null}
            </div>
            <Dialog.Close asChild>
              <Button type="button" variant="ghost" size="icon" aria-label="Cerrar">
                <X aria-hidden />
              </Button>
            </Dialog.Close>
          </div>

          {children ? <div className="mt-4 space-y-3">{children}</div> : null}

          <div className="mt-5 flex flex-col-reverse gap-2 sm:flex-row sm:justify-end">
            <Dialog.Close asChild>
              <Button type="button" variant="secondary">
                Cancelar
              </Button>
            </Dialog.Close>
            <Button
              type={form ? 'submit' : 'button'}
              form={form}
              variant={confirmVariant}
              disabled={pending}
              onClick={form ? undefined : onConfirm}
            >
              {pending ? 'Un momento…' : confirmLabel}
            </Button>
          </div>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
