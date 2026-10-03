'use client';

import { useActionState, useEffect } from 'react';
import { useFormStatus } from 'react-dom';
import { toast } from 'sonner';
import { Button, Card, CardContent, Field, Input } from '@/shared/ui';
import { USERNAME_HINT, USERNAME_PATTERN } from '@/shared/auth/username';
import { changePasswordAction, updateProfileAction } from '../actions';

function SaveButton({ label }: { label: string }) {
  const { pending } = useFormStatus();
  return (
    <Button type="submit" disabled={pending}>
      {pending ? 'Guardando…' : label}
    </Button>
  );
}

export function ProfileForm({ displayName, username }: { displayName: string; username: string | null }) {
  const [profileState, updateProfile] = useActionState(updateProfileAction, { status: 'idle' as const });
  const [passwordState, changePassword] = useActionState(changePasswordAction, { status: 'idle' as const });

  useEffect(() => {
    if (profileState.status === 'success') toast.success('Perfil actualizado');
    if (profileState.status === 'error') toast.error(profileState.message);
  }, [profileState]);

  useEffect(() => {
    if (passwordState.status === 'success') toast.success('Contraseña actualizada');
    if (passwordState.status === 'error') toast.error(passwordState.message);
  }, [passwordState]);

  const passwordError = (name: string) =>
    passwordState.status === 'error' ? passwordState.fieldErrors?.[name] : undefined;

  return (
    <div className="space-y-6">
      <Card>
        <CardContent>
          <form action={updateProfile} className="space-y-3">
            <Field
              label="Tu nombre"
              required
              error={profileState.status === 'error' ? profileState.fieldErrors?.displayName : undefined}
            >
              {(props) => (
                <Input {...props} name="displayName" defaultValue={displayName} maxLength={80} required />
              )}
            </Field>

            <Field
              label="Usuario"
              required
              hint={username ? 'Es con lo que entras. Si lo cambias, entra con el nuevo.' : USERNAME_HINT}
              error={profileState.status === 'error' ? profileState.fieldErrors?.username : undefined}
            >
              {(props) => (
                <Input
                  {...props}
                  name="username"
                  defaultValue={username ?? ''}
                  autoComplete="username"
                  autoCapitalize="none"
                  autoCorrect="off"
                  spellCheck={false}
                  minLength={3}
                  maxLength={32}
                  pattern={USERNAME_PATTERN.source}
                  required
                />
              )}
            </Field>
            <SaveButton label="Guardar" />
          </form>
        </CardContent>
      </Card>

      <Card>
        <CardContent>
          <form action={changePassword} className="space-y-3">
            <p className="text-sm font-semibold">Cambiar contraseña</p>

            <Field label="Contraseña actual" required error={passwordError('currentPassword')}>
              {(props) => (
                <Input {...props} name="currentPassword" type="password" required autoComplete="current-password" />
              )}
            </Field>

            <Field label="Nueva contraseña" required hint="Al menos 12 caracteres." error={passwordError('newPassword')}>
              {(props) => (
                <Input {...props} name="newPassword" type="password" required autoComplete="new-password" />
              )}
            </Field>

            <Field label="Repite la nueva contraseña" required error={passwordError('newPasswordConfirmation')}>
              {(props) => (
                <Input
                  {...props}
                  name="newPasswordConfirmation"
                  type="password"
                  required
                  autoComplete="new-password"
                />
              )}
            </Field>

            <SaveButton label="Cambiar contraseña" />
          </form>
        </CardContent>
      </Card>
    </div>
  );
}
