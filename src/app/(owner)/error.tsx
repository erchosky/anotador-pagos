'use client';

import { RouteError } from '@/shared/ui/route-error';

export default function OwnerError(props: { error: Error & { digest?: string }; reset: () => void }) {
  return <RouteError {...props} home="/panel" />;
}
