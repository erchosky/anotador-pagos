'use client';

import { useActionState, useEffect, useState } from 'react';
import { Archive, Pencil, Plus } from 'lucide-react';
import { toast } from 'sonner';
import { Badge, Button, Card, CardContent, Field, Input, List, Row, useActionOutcome } from '@/shared/ui';
import { archiveCategoryAction, upsertCategoryAction } from '../actions';
import type { CatalogueItem } from '../queries';

/**
 * Expense categories are edited from the UI, never in code (§88).
 * Archiving keeps history intact, so nothing is ever hard-deleted (BR-70).
 */
export function CatalogueManager({ items }: { items: Array<CatalogueItem & { is_system?: boolean }> }) {
  const [state, action] = useActionState(upsertCategoryAction, { status: 'idle' as const });
  const [archiveState, archive] = useActionState(archiveCategoryAction, { status: 'idle' as const });
  const [editing, setEditing] = useState<string | null>(null);
  const [creating, setCreating] = useState(false);

  useActionOutcome(state, (result) => {
    if (result.status === 'success') {
      setEditing(null);
      setCreating(false);
    }
  });

  useEffect(() => {
    if (state.status === 'success') toast.success('Guardado');
    if (state.status === 'error') toast.error(state.message);
  }, [state]);

  useEffect(() => {
    if (archiveState.status === 'success') toast.success('Archivado');
    if (archiveState.status === 'error') toast.error(archiveState.message);
  }, [archiveState]);

  const active = items.filter((item) => !item.archived_at);
  const archived = items.filter((item) => item.archived_at);

  return (
    <div className="space-y-4">
      <List>
        {active.map((item) =>
          editing === item.id ? (
            <div key={item.id} className="p-3">
              <form action={action} className="space-y-2">
                <input type="hidden" name="categoryId" value={item.id} />
                <Field label="Nombre" required>
                  {(props) => <Input {...props} name="name" defaultValue={item.name} maxLength={60} required />}
                </Field>
                <div className="flex gap-2">
                  <Button type="submit" size="sm">
                    Guardar
                  </Button>
                  <Button type="button" variant="ghost" size="sm" onClick={() => setEditing(null)}>
                    Cancelar
                  </Button>
                </div>
              </form>
            </div>
          ) : (
            <Row
              key={item.id}
              title={
                <span className="flex items-center gap-2">
                  {item.name}
                  {item.is_system ? <Badge>Del sistema</Badge> : null}
                </span>
              }
              subtitle={item.usage_count > 0 ? `${item.usage_count} movimientos` : 'Sin uso todavía'}
              trailing={
                <div className="flex items-center gap-1">
                  <Button variant="ghost" size="icon" aria-label="Renombrar" onClick={() => setEditing(item.id)}>
                    <Pencil aria-hidden />
                  </Button>
                  {!item.is_system ? (
                    <form action={archive}>
                      <input type="hidden" name="categoryId" value={item.id} />
                      <Button type="submit" variant="ghost" size="icon" aria-label="Archivar">
                        <Archive aria-hidden />
                      </Button>
                    </form>
                  ) : null}
                </div>
              }
            />
          ),
        )}
      </List>

      {creating ? (
        <Card>
          <CardContent>
            <form action={action} className="space-y-2">
              <Field label="Nombre" required>
                {(props) => <Input {...props} name="name" maxLength={60} required autoFocus />}
              </Field>
              <div className="flex gap-2">
                <Button type="submit" size="sm">
                  Crear
                </Button>
                <Button type="button" variant="ghost" size="sm" onClick={() => setCreating(false)}>
                  Cancelar
                </Button>
              </div>
            </form>
          </CardContent>
        </Card>
      ) : (
        <Button variant="secondary" size="sm" onClick={() => setCreating(true)}>
          <Plus aria-hidden />
          Nueva categoría
        </Button>
      )}

      {archived.length > 0 ? (
        <section className="pt-4">
          <h2 className="pb-2 text-sm font-semibold uppercase tracking-wide text-muted">Archivadas</h2>
          <p className="pb-2 text-xs text-muted">
            Los movimientos antiguos conservan su nombre y siguen contando en los informes.
          </p>
          <List>
            {archived.map((item) => (
              <Row key={item.id} title={<span className="text-muted">{item.name}</span>} subtitle={`${item.usage_count} movimientos`} />
            ))}
          </List>
        </section>
      ) : null}
    </div>
  );
}
