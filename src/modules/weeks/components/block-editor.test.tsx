import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ReportBlock } from '../types';

/**
 * The autosave contract (fix pack §9): one request a while after the last
 * keystroke, the four states on screen, a conflict that stops the autosave
 * until a person decides, and a local copy that survives a reload.
 */
const saveDraftAction = vi.fn();
const previousWeekTemplate = vi.fn(async () => ({ source: null as { starts_on: string; ends_on: string } | null, title: null as string | null, blocks: [] as Array<{ type: string; content: Record<string, unknown>; attachment_id: null }> }));
vi.mock('../actions', () => ({
  saveDraftAction: (...args: unknown[]) => saveDraftAction(...args),
  previousWeekTemplate: (...args: unknown[]) => previousWeekTemplate(...(args as [])),
}));
vi.mock('@/modules/attachments/actions', () => ({
  deleteAttachmentAction: vi.fn(async () => ({ status: 'idle' })),
  uploadAttachmentAction: vi.fn(async () => ({ status: 'idle' })),
}));
vi.mock('@/modules/attachments/image-processing', () => ({ processImage: vi.fn() }));
vi.mock('sonner', () => ({ toast: { success: vi.fn(), error: vi.fn(), info: vi.fn() } }));

const { BlockEditor } = await import('./block-editor');

const blocks: ReportBlock[] = [{ id: 'b1', type: 'PARAGRAPH', content: { text: 'Hola' }, attachment_id: null }];

function renderEditor(draftVersion = 3) {
  return render(
    <BlockEditor reportId="report-1" periodId="period-1" draftVersion={draftVersion} initialTitle="Semana 1" initialBlocks={blocks} initialAssets={{}} />,
  );
}

const status = () => screen.getByTestId('save-status').textContent ?? '';

/** Lets React finish whatever the last action result scheduled. */
const settle = () =>
  act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 300));
  });

beforeEach(() => {
  vi.useFakeTimers({ shouldAdvanceTime: true });
  localStorage.clear();
  saveDraftAction.mockReset();
});

afterEach(async () => {
  // Unmount for real: a pending form action left mounted leaks into the next test.
  await act(async () => cleanup());
  vi.useRealTimers();
});

describe('BlockEditor autosave', () => {
  it('sends one request a while after the last keystroke, not one per keystroke', async () => {
    let resolve!: (value: unknown) => void;
    saveDraftAction.mockImplementation(() => new Promise((r) => (resolve = r)));
    renderEditor();
    const title = screen.getByLabelText('Título de la cuota') as HTMLInputElement;

    expect(status()).toContain('Guardado');
    for (const text of ['S', 'Se', 'Sem', 'Sema']) {
      fireEvent.change(title, { target: { value: text } });
      await act(async () => {
        vi.advanceTimersByTime(500);
      });
    }
    expect(status()).toContain('Cambios pendientes');
    expect(saveDraftAction).not.toHaveBeenCalled();

    await act(async () => {
      vi.advanceTimersByTime(2000);
    });
    expect(saveDraftAction).toHaveBeenCalledTimes(1);
    const payload = saveDraftAction.mock.calls[0]![1] as FormData;
    expect(payload.get('title')).toBe('Sema');
    expect(payload.get('expectedVersion')).toBe('3');
    expect(status()).toContain('Guardando');

    await act(async () => {
      resolve({ status: 'success', message: 'ok', data: { draft_version: 4, has_unpublished_changes: true } });
    });
    await settle();
    expect(status()).toContain('Guardado');
    expect(localStorage.getItem('anotador:draft:report-1')).toBeNull();

    // The next save carries the version the server handed back.
    fireEvent.change(title, { target: { value: 'Semana 2' } });
    await act(async () => {
      vi.advanceTimersByTime(2000);
    });
    expect(saveDraftAction).toHaveBeenCalledTimes(2);
    expect((saveDraftAction.mock.calls[1]![1] as FormData).get('expectedVersion')).toBe('4');
    await act(async () => {
      resolve({ status: 'success', message: 'ok', data: { draft_version: 5, has_unpublished_changes: true } });
    });
  });

  it('keeps typing during a save as unsaved, and never autosaves again after a conflict', async () => {
    const resolvers: Array<(value: unknown) => void> = [];
    saveDraftAction.mockImplementation(() => new Promise((r) => resolvers.push(r)));
    renderEditor();
    const title = screen.getByLabelText('Título de la cuota');

    fireEvent.change(title, { target: { value: 'Uno' } });
    await act(async () => {
      vi.advanceTimersByTime(2000);
    });
    expect(saveDraftAction).toHaveBeenCalledTimes(1);
    expect(status()).toContain('Guardando');

    // Typing while the request is in flight starts no second request.
    await act(async () => {
      fireEvent.change(title, { target: { value: 'Uno y dos' } });
    });
    await act(async () => {
      vi.advanceTimersByTime(3000);
    });
    expect(saveDraftAction).toHaveBeenCalledTimes(1);

    await act(async () => {
      resolvers[0]!({ status: 'error', message: 'Este informe se ha modificado desde otro dispositivo.', code: 'VERSION_CONFLICT' });
    });
    await settle();
    expect(status()).toContain('conflicto');
    expect(screen.getByRole('alert').textContent).toMatch(/otro dispositivo|otra pestaña|otra sesión|otro sitio/i);

    // No silent overwrite: the timer does not fire a second save.
    await act(async () => {
      vi.advanceTimersByTime(10_000);
    });
    expect(saveDraftAction).toHaveBeenCalledTimes(1);
    // …and the unsaved text is still in the browser for recovery.
    const copy = JSON.parse(localStorage.getItem('anotador:draft:report-1') ?? 'null') as { title: string; version: number } | null;
    expect(copy).toMatchObject({ title: 'Uno y dos', version: 3 });
  });

  it('shows the error state when the save fails for another reason', async () => {
    saveDraftAction.mockResolvedValue({ status: 'error', message: 'Sin conexión.', code: 'UNKNOWN' });
    renderEditor();
    fireEvent.change(screen.getByLabelText('Título de la cuota'), { target: { value: 'Falla' } });
    await act(async () => {
      vi.advanceTimersByTime(2000);
    });
    await settle();
    expect(status()).toContain('Error al guardar');
  });

  it('offers the local copy left for this very draft version, and drops a stale one', async () => {
    localStorage.setItem('anotador:draft:report-1', JSON.stringify({ version: 3, title: 'Recuperada', blocks, at: new Date().toISOString() }));
    renderEditor(3);
    await act(async () => {
      vi.advanceTimersByTime(10);
    });
    expect(screen.getByRole('status').textContent).toMatch(/borrador sin guardar/i);
    expect(screen.getByRole('button', { name: 'Recuperarlo' })).toBeTruthy();

    await act(async () => cleanup());
    localStorage.setItem('anotador:draft:report-1', JSON.stringify({ version: 2, title: 'Vieja', blocks, at: new Date().toISOString() }));
    renderEditor(3);
    await act(async () => {
      vi.advanceTimersByTime(10);
    });
    expect(screen.queryByRole('button', { name: 'Recuperarlo' })).toBeNull();
    expect(localStorage.getItem('anotador:draft:report-1')).toBeNull();
  });


  it('clones the previous week as fresh blocks: new ids, no files, nothing but structure and text (fix pack §10)', async () => {
    saveDraftAction.mockResolvedValue({ status: 'success', message: 'ok', data: { draft_version: 4, has_unpublished_changes: true } });
    previousWeekTemplate.mockResolvedValue({
      source: { starts_on: '2026-06-01', ends_on: '2026-06-07' },
      title: 'Semana anterior',
      blocks: [
        { type: 'HEADING', content: { text: 'Hecho' }, attachment_id: null },
        { type: 'PARAGRAPH', content: { text: 'Tres reels y dos historias' }, attachment_id: null },
      ],
    });
    render(<BlockEditor reportId="report-2" periodId="period-2" draftVersion={1} initialTitle="" initialBlocks={[]} initialAssets={{}} />);

    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: /usar la cuota anterior/i }));
    });
    expect(previousWeekTemplate).toHaveBeenCalledWith('period-2');
    await settle();
    expect(screen.getByRole('dialog').textContent).toMatch(/fotos y archivos no se copian/i);
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Aplicar plantilla' }));
    });

    // The clone is text only and gets saved like anything typed. No id travels
    // with it: the editor strips its own ids and the database assigns new ones,
    // so nothing of the source week — ids, files, money — can come along.
    await act(async () => {
      vi.advanceTimersByTime(2000);
    });
    expect(saveDraftAction).toHaveBeenCalledTimes(1);
    const payload = saveDraftAction.mock.calls[0]![1] as FormData;
    expect(payload.get('title')).toBe('Semana anterior');
    const saved = JSON.parse(String(payload.get('blocks'))) as Array<Record<string, unknown>>;
    expect(saved.map((b) => b.type)).toEqual(['HEADING', 'PARAGRAPH']);
    expect(saved.map((b) => b.content)).toEqual([{ text: 'Hecho' }, { text: 'Tres reels y dos historias' }]);
    expect(saved.every((b) => b.attachment_id === null)).toBe(true);
    expect(saved.every((b) => Object.keys(b).sort().join(',') === 'attachment_id,content,type')).toBe(true);
    await settle();
  });
});
