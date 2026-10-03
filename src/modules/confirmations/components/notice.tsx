import { Card, CardContent } from '@/shared/ui';

/** A centred card with an icon and two lines: the state of a request that cannot be signed right now. */
export function Notice({ icon, title, description }: { icon: React.ReactNode; title: string; description: string }) {
  return (
    <Card>
      <CardContent className="space-y-2 py-8 text-center">
        <span className="mx-auto block w-fit text-muted [&_svg]:size-7">{icon}</span>
        <p className="text-sm font-semibold">{title}</p>
        <p className="mx-auto max-w-[40ch] text-sm text-muted">{description}</p>
      </CardContent>
    </Card>
  );
}
