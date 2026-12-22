/**
 * The cart sheet, rendered.
 *
 * Two things are worth asserting here and neither is visual. The first is that the sheet behaves
 * like a dialog -- labelled, dismissible by Escape, focus moved in and handed back -- because
 * nobody will test that by hand. The second is that it cannot place an order: the buttons speak to
 * Genie, so the confirm-before-order rule still holds even for someone who only ever taps.
 */

import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { CartSheet } from './CartSheet';
import type { Cart } from '../types';

afterEach(() => {
  cleanup();
});

const cart: Cart = {
  cart_id: 'c1',
  restaurant_id: 'R109',
  restaurant_name: 'Urban Junction 109',
  items: [
    {
      dish_id: 'D1',
      name: 'Pani Puri (Special)',
      qty: 2,
      unit_price: 92,
      line_total: 184,
      veg_type: 'veg',
      spice_level: 3,
      allergens: [],
    },
  ],
  item_count: 2,
  subtotal: 184,
  delivery_fee: 29,
  total: 213,
  eta_minutes: 29,
  needs_extra_confirmation: false,
  budget_note: null,
};

describe('the cart sheet', () => {
  it('is a labelled dialog', () => {
    render(<CartSheet cart={cart} onClose={vi.fn()} onAsk={vi.fn()} />);
    expect(screen.getByRole('dialog', { name: 'Your cart' })).toBeTruthy();
  });

  it('shows every line and the real total, delivery included', () => {
    render(<CartSheet cart={cart} onClose={vi.fn()} onAsk={vi.fn()} />);
    expect(screen.getByText('Pani Puri (Special)')).toBeTruthy();
    expect(screen.getByText('2x')).toBeTruthy();
    // Rs 184 is both the line total and the subtotal, so count rather than match once.
    expect(screen.getAllByText('Rs 184')).toHaveLength(2);
    expect(screen.getByText('Rs 29')).toBeTruthy();
    expect(screen.getByText('Rs 213')).toBeTruthy();
  });

  it('says Free rather than Rs 0 when delivery is free', () => {
    render(<CartSheet cart={{ ...cart, delivery_fee: 0, total: 184 }} onClose={vi.fn()} onAsk={vi.fn()} />);
    expect(screen.getByText('Free')).toBeTruthy();
  });

  it('moves focus into the sheet when it opens', () => {
    render(<CartSheet cart={cart} onClose={vi.fn()} onAsk={vi.fn()} />);
    const dialog = screen.getByRole('dialog', { name: 'Your cart' });
    expect(dialog.contains(document.activeElement)).toBe(true);
  });

  it('closes on Escape', async () => {
    const onClose = vi.fn();
    render(<CartSheet cart={cart} onClose={onClose} onAsk={vi.fn()} />);
    await userEvent.keyboard('{Escape}');
    expect(onClose).toHaveBeenCalled();
  });

  it('offers exactly one control called Close cart, not two', () => {
    render(<CartSheet cart={cart} onClose={vi.fn()} onAsk={vi.fn()} />);
    expect(screen.getAllByRole('button', { name: 'Close cart' })).toHaveLength(1);
  });

  it('closes when the area behind it is tapped', async () => {
    const onClose = vi.fn();
    const { container } = render(<CartSheet cart={cart} onClose={onClose} onAsk={vi.fn()} />);
    const scrim = container.querySelector('.sheet-dismiss');
    expect(scrim).toBeTruthy();
    await userEvent.click(scrim as Element);
    expect(onClose).toHaveBeenCalled();
  });

  it('stops the page behind it scrolling, and lets it scroll again afterwards', () => {
    const { unmount } = render(<CartSheet cart={cart} onClose={vi.fn()} onAsk={vi.fn()} />);
    expect(document.body.style.overflow).toBe('hidden');
    unmount();
    expect(document.body.style.overflow).not.toBe('hidden');
  });

  /*
   * The important one. An order is only ever placed by saying yes to a priced preview, so this
   * button hands the request back to the agent rather than calling the commerce API itself.
   */
  it('asks Genie to review rather than placing the order itself', async () => {
    const onAsk = vi.fn();
    const onClose = vi.fn();
    render(<CartSheet cart={cart} onClose={onClose} onAsk={onAsk} />);
    await userEvent.click(screen.getByRole('button', { name: /Review and place/ }));
    expect(onAsk).toHaveBeenCalledWith('place the order');
    expect(onClose).toHaveBeenCalled();
  });

  it('puts the amount on the button, so a tap is never a blind yes', () => {
    render(<CartSheet cart={cart} onClose={vi.fn()} onAsk={vi.fn()} />);
    expect(screen.getByRole('button', { name: 'Review and place - Rs 213' })).toBeTruthy();
  });

  it('clears the cart through Genie too', async () => {
    const onAsk = vi.fn();
    render(<CartSheet cart={cart} onClose={vi.fn()} onAsk={onAsk} />);
    await userEvent.click(screen.getByRole('button', { name: 'Clear' }));
    expect(onAsk).toHaveBeenCalledWith('empty my cart');
  });
});
