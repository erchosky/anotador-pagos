'use client';

import { useActionState } from 'react';
import { useFormStatus } from 'react-dom';
import { AlertCircle, LogIn } from 'lucide-react';
import { Button, Field, Input } from '@/shared/ui';
import { signInAction } from '../actions';
import type { ActionState } from '@/shared/validation';

function SubmitButton() {
  const { pending } = useFormStatus();
  return (
    <Button type="submit" size="lg" block disabled={pending}>
      <LogIn aria-hidden />
      {pending ? 'Entrando…' : 'Entrar'}
    </Button>
  );
}

export function LoginForm({ next }: { next?: string }) {
  const [state, action] = useActionState<ActionState<undefined>, FormData>(signInAction, { status: 'idle' });

  return (
    <form action={action} className="space-y-4" noValidate>
      {next ? <input type="hidden" name="next" value={next} /> : null}
      <Field label="Usuario">
        {(props) => (
          <Input
            {...props}
            name="username"
            type="text"
            autoComplete="username"
            autoCapitalize="none"
            autoCorrect="off"
            spellCheck={false}
            inputMode="text"
            required
          />
        )}
      </Field>

      <Field label="Contraseña">
        {(props) => <Input {...props} name="password" type="password" autoComplete="current-password" required />}
      </Field>

      {state.status === 'error' ? (
        <p role="alert" className="flex items-start gap-2 rounded-sm bg-danger-soft px-3 py-2 text-sm text-danger">
          <AlertCircle aria-hidden className="mt-0.5 size-4 shrink-0" />
          {state.message}
        </p>
      ) : null}

      <SubmitButton />
    </form>
  );
}
