/**
 * Browsing the catalogue.
 *
 * The point of this page is that the 120 restaurants and 3,000 dishes behind the commerce API are
 * reachable without asking Genie. What is asserted here is that its filters are the tool's own
 * parameters rather than a second implementation in the browser -- a filter re-done in the client
 * is a filter that can disagree with the server about what a diner may eat.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { BrowsePage } from './BrowsePage';

const hit = {
  restaurant_id: 'R031',
  name: 'Biryani Express 31',
  city: 'Bengaluru',
  cuisine: 'Biryani',
  description: 'Dum biryani.',
  rating: 4.7,
  price_band: 'Rs Rs',
  open_hours: '11:00-23:00',
  is_open_now: true,
  distance_km: 2.4,
  eta_minutes: 36,
  data_sanitised: false,
  match_count: 25,
  matched_dishes: [
    {
      dish_id: 'D1',
      name: 'Chicken Biryani',
      price: 257,
      rating: 4.5,
      veg_type: 'nonveg' as const,
      spice_level: 4,
      restaurant_id: 'R031',
      restaurant_name: 'Biryani Express 31',
      eta_minutes: 36,
      blocked_reason: null,
    },
  ],
};

/** Every call the page makes, so a test can read the query string it built. */
let calls: string[] = [];

function mockSearch(body: Record<string, unknown>) {
  calls = [];
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string) => {
      calls.push(String(url));
      return new Response(JSON.stringify(body), { status: 200, headers: { 'content-type': 'application/json' } });
    }),
  );
}

beforeEach(() => {
  mockSearch({ results: [hit], count: 1, notes: [], relaxed: [] });
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe('browsing restaurants', () => {
  it('lists a restaurant with its rating, distance and wait', async () => {
    render(<BrowsePage go={vi.fn()} cityLabel="Bengaluru" />);
    expect(await screen.findByText('Biryani Express 31')).toBeTruthy();
    expect(screen.getByLabelText('Rated 4.7 out of 5')).toBeTruthy();
    expect(screen.getByText(/2\.4 km/)).toBeTruthy();
    expect(screen.getByText(/36 min/)).toBeTruthy();
  });

  it('links a restaurant to its menu, as a real link', async () => {
    render(<BrowsePage go={vi.fn()} cityLabel="Bengaluru" />);
    const link = await screen.findByRole('link', { name: /Biryani Express 31/ });
    expect(link.getAttribute('href')).toBe('/r/R031');
  });

  it('routes in place when the link is clicked', async () => {
    const go = vi.fn();
    render(<BrowsePage go={go} cityLabel="Bengaluru" />);
    await userEvent.click(await screen.findByRole('link', { name: /Biryani Express 31/ }));
    expect(go).toHaveBeenCalledWith({ name: 'menu', restaurantId: 'R031' });
  });

  /*
   * Each of these sends the commerce API's own parameter. "Spicy" is spice_min=4 because that is
   * what the dataset's scale means by spicy, and the same number the MCP tool's description gives
   * an agent -- so the chip and the sentence "something spicy" cannot drift apart.
   */
  it('turns its chips into the search parameters the tool declares', async () => {
    render(<BrowsePage go={vi.fn()} cityLabel="Bengaluru" />);
    await screen.findByText('Biryani Express 31');

    await userEvent.click(screen.getByRole('button', { name: 'Spicy' }));
    await waitFor(() => expect(calls.at(-1)).toContain('spice_min=4'));

    await userEvent.click(screen.getByRole('button', { name: 'Under 30 min' }));
    await waitFor(() => expect(calls.at(-1)).toContain('max_eta_minutes=30'));

    await userEvent.click(screen.getByRole('button', { name: 'Rated 4.5+' }));
    await waitFor(() => expect(calls.at(-1)).toContain('min_rating=4.5'));

    await userEvent.click(screen.getByRole('button', { name: 'Pure veg' }));
    await waitFor(() => expect(calls.at(-1)).toContain('veg_only=true'));
  });

  it('marks a chosen chip as pressed, so it is not colour alone', async () => {
    render(<BrowsePage go={vi.fn()} cityLabel="Bengaluru" />);
    const chip = screen.getByRole('button', { name: 'Spicy' });
    expect(chip.getAttribute('aria-pressed')).toBe('false');
    await userEvent.click(chip);
    expect(chip.getAttribute('aria-pressed')).toBe('true');
  });

  it('sends several cuisines as one parameter', async () => {
    render(<BrowsePage go={vi.fn()} cityLabel="Bengaluru" />);
    await screen.findByText('Biryani Express 31');
    await userEvent.click(screen.getByRole('button', { name: 'Biryani' }));
    await userEvent.click(screen.getByRole('button', { name: 'Chinese' }));
    await waitFor(() => expect(calls.at(-1)).toContain('cuisines=Biryani%2CChinese'));
  });

  /*
   * The server relaxes a soft constraint rather than returning nothing, and says which. Repeating
   * that here is what stops the page looking like it ignored a filter.
   */
  it('says which constraint the server had to drop, and that diet was not one', async () => {
    mockSearch({ results: [hit], count: 1, notes: [], relaxed: ['spice level'] });
    render(<BrowsePage go={vi.fn()} cityLabel="Bengaluru" />);
    expect(await screen.findByText(/this dropped: spice level/)).toBeTruthy();
    expect(screen.getByText(/diet and allergies were never relaxed/)).toBeTruthy();
  });

  it('says so plainly when nothing matches', async () => {
    mockSearch({ results: [], count: 0, notes: [], relaxed: [] });
    render(<BrowsePage go={vi.fn()} cityLabel="Bengaluru" />);
    expect(await screen.findByText('Nothing here')).toBeTruthy();
  });

  it('flags a closed kitchen in the list', async () => {
    mockSearch({ results: [{ ...hit, is_open_now: false }], count: 1, notes: [], relaxed: [] });
    render(<BrowsePage go={vi.fn()} cityLabel="Bengaluru" />);
    expect(await screen.findByText('Closed now')).toBeTruthy();
  });

  it('reports a search that failed instead of showing an empty list', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => new Response(JSON.stringify({ error: { message: 'Search is unavailable.', code: 'OOPS' } }), { status: 500 })),
    );
    render(<BrowsePage go={vi.fn()} cityLabel="Bengaluru" />);
    expect(await screen.findByText('Search is unavailable.')).toBeTruthy();
  });
});
