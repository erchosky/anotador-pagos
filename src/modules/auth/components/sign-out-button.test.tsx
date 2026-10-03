import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const signOutAction = vi.fn(() => Promise.resolve());
const releasePushSubscription = vi.fn();
vi.mock('../actions', () => ({ signOutAction: (...args: unknown[]) => signOutAction(...(args as [])) }));
vi.mock('@/modules/push/release', () => ({ releasePushSubscription: () => releasePushSubscription() }));

import { SignOutButton } from './sign-out-button';

describe('SignOutButton', () => {
  beforeEach(() => {
    signOutAction.mockClear();
    releasePushSubscription.mockReset();
  });
  afterEach(async () => {
    await act(async () => cleanup());
  });

  it('with a subscription: the endpoint travels with the sign-out', async () => {
    releasePushSubscription.mockResolvedValue({ endpoint: 'https://push.example/e', unsubscribed: true });
    render(<SignOutButton />);
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Salir' }));
    });
    expect(signOutAction).toHaveBeenCalledWith('https://push.example/e');
  });

  it('without a subscription: signs out with nothing to forget', async () => {
    releasePushSubscription.mockResolvedValue({ endpoint: null, unsubscribed: false });
    render(<SignOutButton />);
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Salir' }));
    });
    expect(signOutAction).toHaveBeenCalledWith(null);
  });

  it('when the push layer blows up: still signs out', async () => {
    releasePushSubscription.mockRejectedValue(new Error('push is broken'));
    render(<SignOutButton />);
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Salir' }));
    });
    expect(signOutAction).toHaveBeenCalledWith(null);
  });
});
