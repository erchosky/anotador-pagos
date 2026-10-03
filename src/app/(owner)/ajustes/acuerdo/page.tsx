import type { Metadata } from 'next';
import Link from 'next/link';
import { ArrowLeft } from 'lucide-react';
import { requireOwnerPage } from '@/shared/auth';
import { formatShortDate } from '@/shared/dates';
import { Badge, Button, Card, CardContent, PageContainer, PageHeader, Section } from '@/shared/ui';
import { getAgreement } from '@/modules/agreements/queries';
import { AgreementEnd } from '@/modules/agreements/components/agreement-end';
import {
  EnsurePeriodsButton,
  PauseSettings,
  RateSettings,
} from '@/modules/agreements/components/agreement-settings';

export const metadata: Metadata = { title: 'Acuerdo' };
export const dynamic = 'force-dynamic';

const STATUS_LABELS = {
  DRAFT: 'Borrador',
  ACTIVE: 'Activo',
  PAUSED: 'Pausado',
  ENDED: 'Terminado',
} as const;

export default async function AgreementPage() {
  const session = await requireOwnerPage();
  const agreement = await getAgreement(session);

  return (
    <PageContainer>
      <div className="pb-3">
        <Button asChild variant="ghost" size="sm" className="-ml-2">
          <Link href="/ajustes">
            <ArrowLeft aria-hidden />
            Ajustes
          </Link>
        </Button>
      </div>

      <PageHeader title="Acuerdo" description="Tarifa, fechas, pausas y fin del acuerdo." />

      <Card>
        <CardContent className="space-y-2">
          <div className="flex items-start justify-between gap-3">
            <div>
              <p className="text-sm font-semibold">{agreement.name}</p>
              <p className="text-sm text-muted">
                {agreement.client_name ? `Con ${agreement.client_name}` : 'Sin cliente asignado todavía'}
              </p>
            </div>
            <Badge tone={agreement.status === 'ACTIVE' ? 'positive' : 'neutral'}>
              {STATUS_LABELS[agreement.status]}
            </Badge>
          </div>
          <p className="text-xs text-muted">
            Empezó el {formatShortDate(agreement.starts_on)}
            {agreement.ends_on ? ` · termina el ${formatShortDate(agreement.ends_on)}` : ''} ·{' '}
            {agreement.weekCount} {agreement.weekCount === 1 ? 'cuota generada' : 'cuotas generadas'}
          </p>
        </CardContent>
      </Card>

      <Section title="Tarifa">
        <RateSettings agreement={agreement} />
      </Section>

      <Section title="Pausas">
        <PauseSettings agreement={agreement} />
      </Section>

      <Section title="Fin del acuerdo">
        <AgreementEnd agreement={agreement} />
      </Section>

      <Section title="Cuotas">
        <Card>
          <CardContent className="space-y-2">
            <p className="text-sm text-muted">
              Cada mes se generan solas sus cuatro cuotas (1–7, 8–14, 15–21 y 22–fin de mes) el día que empieza. Si algo
              se ha quedado atrás, puedes forzarlo aquí: la operación no duplica nada.
            </p>
            <EnsurePeriodsButton />
          </CardContent>
        </Card>
      </Section>
    </PageContainer>
  );
}
