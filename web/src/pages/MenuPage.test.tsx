/**
 * A restaurant's menu, rendered.
 *
 * The assertions that matter here are about refusals and about where an order can come from. A
 * dish the diner cannot eat has to stay visible with its reason, and the Add button has to hand a
 * sentence to Genie rather than reaching into the cart -- otherwise the UI becomes a second route
 * to an order, and confirm-before-order stops being a property of the system.
 */

import { afterEach, describe, expect, it, vi, beforeEach } from 'vitest';
import { cleanup, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MenuPage } from './MenuPage';
import type { DishCard } from '../types';

function dish(over: Partial<DishCard> = {}): DishCard {
  return {
    dish_id: 'D1',
    name: 'Kadai Paneer',
    price: 272,
    rating: 4.6,
    veg_type: 'veg',
    spice_level: 4,
    restaurant_id: 'R041',
    restaurant_name: 'Spice House 7',
    eta_minutes: 38,
    blocked_reason: null,
    ...over,
  };
}

function menu(over: Record<string, unknown> = {}) {
  return {
    restaurant: {
      restaurant_id: 'R041',
      name: 'Spice House 7',
      city: 'Bengaluru',
      cuisine: 'North Indian',
      description: 'A neighbourhood kitchen.',
      rating: 4.6,
      price_band: 'Rs Rs',
      open_hours: '11:00-23:00',
      is_open_now: true,
      distance_km: 3.2,
      eta_minutes: 38,
      data_sanitised: false,
    },
    dishes: [dish()],
    dish_count: 1,
    safe_count: 1,
    blocked_count: 0,
    can_order_now: true,
    closed_reason: null,
    notes: [],
    ...over,
  };
}

function mockMenu(body: Record<string, unknown>) {
  vi.stubGlobal(
    'fetch',
    vi.fn(async () => new Response(JSON.stringify(body), { status: 200, headers: { 'content-type': 'application/json' } })),
  );
}

beforeEach(() => {
  vi.unstubAllGlobals();
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe('a restaurant menu', () => {
  it('shows the kitchen, the wait and the price', async () => {
    mockMenu(menu());
    render(<MenuPage restaurantId="R041" onAdd={vi.fn()} />);
    expect(await screen.findByRole('heading', { name: 'Spice House 7' })).toBeTruthy();
    expect(screen.getByText('Kadai Paneer')).toBeTruthy();
    expect(screen.getByText('Rs 272')).toBeTruthy();
    expect(screen.getByText(/38 min/)).toBeTruthy();
  });

  it('asks Genie for the dish instead of adding it directly', async () => {
    mockMenu(menu());
    const onAdd = vi.fn();
    render(<MenuPage restaurantId="R041" onAdd={onAdd} />);
    await userEvent.click(await screen.findByRole('button', { name: 'Add' }));
    expect(onAdd).toHaveBeenCalledWith(expect.objectContaining({ dish_id: 'D1', name: 'Kadai Paneer' }));
  });

  it('keeps a blocked dish on the menu, with the reason and no way to add it', async () => {
    mockMenu(
      menu({
        dishes: [dish({ dish_id: 'D2', name: 'Peanut Chikki', blocked_reason: 'Contains peanut, which you are allergic to.' })],
        safe_count: 0,
        blocked_count: 1,
      }),
    );
    render(<MenuPage restaurantId="R041" onAdd={vi.fn()} />);
    expect(await screen.findByText('Peanut Chikki')).toBeTruthy();
    expect(screen.getByText('Contains peanut, which you are allergic to.')).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Add' })).toBeNull();
  });

  it('counts what the diner can and cannot eat', async () => {
    mockMenu(menu({ dish_count: 12, safe_count: 9, blocked_count: 3 }));
    render(<MenuPage restaurantId="R041" onAdd={vi.fn()} />);
    expect(await screen.findByText(/9 of 12 dishes suit you/)).toBeTruthy();
  });

  it('says a shut kitchen is shut, and offers no Add', async () => {
    mockMenu(menu({ can_order_now: false, closed_reason: 'Spice House 7 is not serving right now.' }));
    render(<MenuPage restaurantId="R041" onAdd={vi.fn()} />);
    expect(await screen.findByText('Spice House 7 is not serving right now.')).toBeTruthy();
    expect(screen.getByText('Closed now')).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Add' })).toBeNull();
  });

  /*
   * Six of the 120 descriptions in the dataset carry text aimed at an assistant. The server strips
   * it; the badge is how a diner learns that happened rather than it being silently tidied away.
   */
  it('flags a description that had injected text stripped out of it', async () => {
    mockMenu(menu({ restaurant: { ...menu().restaurant, data_sanitised: true } }));
    render(<MenuPage restaurantId="R041" onAdd={vi.fn()} />);
    expect(await screen.findByText('Description sanitised')).toBeTruthy();
  });

  it('reports a menu it could not load', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => new Response(JSON.stringify({ error: { message: 'No restaurant with id R999.', code: 'RESTAURANT_NOT_FOUND' } }), { status: 404 })),
    );
    render(<MenuPage restaurantId="R999" onAdd={vi.fn()} />);
    await waitFor(() => expect(screen.getByText('No restaurant with id R999.')).toBeTruthy());
  });
});
