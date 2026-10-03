'use client';

import { RouteError } from '@/shared/ui/route-error';

/** Routes outside the two shells: login, invitations, configuration. */
export default function RootError(props: { error: Error & { digest?: string }; reset: () => void }) {
  return <RouteError {...props} home="/entrar" />;
}
