import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { NotificationItem } from '../queries';

/**
 * A notification is a link and a separate "Leído" control (fix pack §11):
 * never a form inside a link, and the link goes where the role can go.
 */
const markRead = vi.fn(async (_state: unknown, _data: FormData) => ({ status: 'success', message: 'ok', data: undefined }));
const markAll = vi.fn(async (_state: unknown, _data: FormData) => ({ status: 'success', message: 'ok', data: undefined }));
vi.mock('../actions', () => ({
  markNotificationReadAction: (state: unknown, data: FormData) => markRead(state, data),
  markAllNotificationsReadAction: (state: unknown, data: FormData) => markAll(state, data),
}));
vi.mock('sonner', () => ({ toast: { success: vi.fn(), error: vi.fn() } }));

const { NotificationList } = await import('./notification-list');

const item = (over: Partial<NotificationItem>): NotificationItem => ({
  id: over.id ?? 'n1',
  type: 'PAYMENT_RECORDED',
  payload: { amount_minor: 7500 },
  deep_link: '/pagos/abc',
  read_at: null,
  created_at: new Date().toISOString(),
  actor_name: null,
  actor_type: 'USER',
  ...over,
});

afterEach(() => cleanup());

describe('NotificationList', () => {
  it('renders the link and the "Leído" form as siblings, never nested', () => {
    render(<NotificationList notifications={[item({})]} returnPath="/cliente/avisos" role="CLIENT" />);
    const row = screen.getByTestId('notification');
    const link = screen.getByTestId('notification-link') as HTMLAnchorElement;
    const button = screen.getByRole('button', { name: 'Marcar como leído' });
    expect(link.closest('form')).toBeNull();
    expect(button.closest('a')).toBeNull();
    expect(link.querySelector('form')).toBeNull();
    expect(row.contains(link) && row.contains(button)).toBe(true);
    expect(link.parentElement).toBe(button.closest('form')!.parentElement);
  });

  it('opens through the route that marks it read, towards the CLIENT route or the OWNER one', () => {
    render(<NotificationList notifications={[item({})]} returnPath="/cliente/avisos" role="CLIENT" />);
    const client = screen.getByTestId('notification-link') as HTMLAnchorElement;
    expect(client.getAttribute('href')).toBe('/api/avisos/n1');
    expect(client.dataset['target']).toBe('/cliente/pagos/abc');
    cleanup();
    render(<NotificationList notifications={[item({})]} returnPath="/mas" role="OWNER" />);
    const owner = screen.getByTestId('notification-link') as HTMLAnchorElement;
    expect(owner.getAttribute('href')).toBe('/api/avisos/n1');
    expect(owner.dataset['target']).toBe('/pagos/abc');
  });

  it('marks one as read with its id, and offers "todo" only while something is unread', async () => {
    render(
      <NotificationList
        notifications={[item({ id: 'n1' }), item({ id: 'n2', read_at: new Date().toISOString() })]}
        returnPath="/cliente/avisos"
        role="CLIENT"
      />,
    );
    expect(screen.getAllByRole('button', { name: 'Marcar como leído' })).toHaveLength(1);
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Marcar todo como leído' }));
    });
    expect(markAll).toHaveBeenCalledTimes(1);
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Marcar como leído' }));
    });
    expect(markRead).toHaveBeenCalledTimes(1);
    expect(markRead.mock.calls[0]![1].get('notificationId')).toBe('n1');

    cleanup();
    render(<NotificationList notifications={[item({ read_at: new Date().toISOString() })]} returnPath="/cliente/avisos" role="CLIENT" />);
    expect(screen.queryByRole('button', { name: 'Marcar todo como leído' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Marcar como leído' })).toBeNull();
  });
});
