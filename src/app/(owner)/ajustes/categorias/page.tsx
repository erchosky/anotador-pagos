import type { Metadata } from 'next';
import Link from 'next/link';
import { ArrowLeft } from 'lucide-react';
import { requireOwnerPage } from '@/shared/auth';
import { Button, PageContainer, PageHeader } from '@/shared/ui';
import { listCategories } from '@/modules/finance/queries';
import { CatalogueManager } from '@/modules/finance/components/catalogue-manager';

export const metadata: Metadata = { title: 'Categorías de gasto' };
export const dynamic = 'force-dynamic';

/**
 * The one catalogue the OWNER still edits. Income sources left the screen with
 * the rest of the external-income flow (0038): the payments of the agreement
 * arrive under their own system source and need no maintenance.
 */
export default async function CategoriesPage() {
  const session = await requireOwnerPage();
  const categories = await listCategories(session);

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

      <PageHeader title="Categorías de gasto" description="Cómo clasificas lo que gastas." />

      <CatalogueManager items={categories} />
    </PageContainer>
  );
}
