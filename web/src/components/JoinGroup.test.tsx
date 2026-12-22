/**
 * The group-order join page, rendered in jsdom.
 *
 * The server-side guarantees are covered by `npm run group:smoke`. What these check is the part a
 * friend actually touches: that the page asks who they are before letting them add anything, that
 * a refusal from the server is shown rather than swallowed, and that a dead link says so instead
 * of spinning.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { JoinGroup } from './JoinGroup';

const CODE = 'a'.repeat(32);

const VIEW = {
  host: 'Priya',
  restaurant_id: 'R001',
  cart: {
    items: [
      { dish_id: 'D0001', name: 'Paneer Tikka', qty: 1, line_total: 220, added_by: null },
      { dish_id: 'D0002', name: 'Jeera Rice', qty: 2, line_total: 180, added_by: 'Asha' },
    ],
    subtotal: 400,
    total: 429,
    restaurant_name: 'Masala Kitchen 17',
  },
  menu: [
    { dish_id: 'D0003', name: 'Dal Tadka', price: 190, veg_type: 'veg', spice_level: 2, allergens: [] },
    { dish_id: 'D0004', name: 'Peanut Chaat', price: 120, veg_type: 'veg', spice_level: 3, allergens: ['peanut'] },
  ],
};

/** The join page talks to fetch directly, and reads res.json(). */
function mockFetch(handler: (url: string, init?: RequestInit) => { status: number; body: unknown }) {
  const calls: { url: string; body: unknown }[] = [];
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string, init?: RequestInit) => {
      calls.push({ url, body: init?.body ? JSON.parse(String(init.body)) : undefined });
      const { status, body } = handler(url, init);
      return { ok: status >= 200 && status < 300, status, json: async () => body } as Response;
    }),
  );
  return calls;
}

beforeEach(() => localStorage.clear());

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('JoinGroup', () => {
  it('asks who you are before showing the order', async () => {
    mockFetch(() => ({ status: 200, body: VIEW }));
    render(<JoinGroup code={CODE} />);

    expect(screen.getByLabelText(/your name/i)).toBeDefined();
    // No account to make: the link is the whole permission.
    expect(screen.queryByLabelText(/password/i)).toBeNull();
    expect((screen.getByRole('button', { name: /continue/i }) as HTMLButtonElement).disabled).toBe(true);
  });

  it('shows the host, the cart and who added what', async () => {
    mockFetch(() => ({ status: 200, body: VIEW }));
    const user = userEvent.setup();
    render(<JoinGroup code={CODE} />);

    await user.type(screen.getByLabelText(/your name/i), 'Rohit');
    await user.click(screen.getByRole('button', { name: /continue/i }));

    await waitFor(() => expect(screen.getByText(/Masala Kitchen 17/)).toBeDefined());
    expect(screen.getByText(/Jeera Rice/)).toBeDefined();
    // Attribution is the point of a group order.
    expect(screen.getByText(/Asha/)).toBeDefined();
    expect(screen.getByText(/Rs 429/)).toBeDefined();
    // And it is clear who places it.
    expect(screen.getByText(/Only Priya can place this order/i)).toBeDefined();
  });

  it('sends the name with the dish, so the host knows whose it is', async () => {
    const calls = mockFetch((url) =>
      url.includes('/items') ? { status: 200, body: { cart: VIEW.cart } } : { status: 200, body: VIEW },
    );
    const user = userEvent.setup();
    render(<JoinGroup code={CODE} />);

    await user.type(screen.getByLabelText(/your name/i), 'Rohit');
    await user.click(screen.getByRole('button', { name: /continue/i }));
    await waitFor(() => expect(screen.getByText(/Dal Tadka/)).toBeDefined());

    const addButtons = screen.getAllByRole('button', { name: /^add$/i });
    await user.click(addButtons[0]);

    await waitFor(() => {
      const post = calls.find((c) => c.url.includes('/items'));
      expect(post).toBeDefined();
      expect((post!.body as { name: string; dish_id: string }).name).toBe('Rohit');
      expect((post!.body as { dish_id: string }).dish_id).toBe('D0003');
    });
  });

  it("shows the server's refusal when a dish breaks the host's allergies", async () => {
    mockFetch((url) =>
      url.includes('/items')
        ? {
            status: 422,
            body: {
              error: {
                code: 'ALLERGEN_BLOCKED',
                message: 'Peanut Chaat contains peanut, which Priya is allergic to.',
              },
            },
          }
        : { status: 200, body: VIEW },
    );
    const user = userEvent.setup();
    render(<JoinGroup code={CODE} />);

    await user.type(screen.getByLabelText(/your name/i), 'Rohit');
    await user.click(screen.getByRole('button', { name: /continue/i }));
    await waitFor(() => expect(screen.getByText(/Peanut Chaat/)).toBeDefined());

    const addButtons = screen.getAllByRole('button', { name: /^add$/i });
    await user.click(addButtons[1]);

    // The refusal is the server's, and it reaches the person who tried.
    await waitFor(() => expect(screen.getByText(/allergic to/i)).toBeDefined());
  });

  it('says plainly when the link is dead rather than spinning', async () => {
    mockFetch(() => ({ status: 404, body: { error: { code: 'SHARE_LINK_INVALID' } } }));
    render(<JoinGroup code={CODE} />);

    await waitFor(() => expect(screen.getByText(/this order/i)).toBeDefined());
    expect(screen.getByText(/has closed/i)).toBeDefined();
  });

  it('remembers the name, so a second dish does not ask again', async () => {
    localStorage.setItem('twiggy.group.name', 'Asha');
    mockFetch(() => ({ status: 200, body: VIEW }));
    render(<JoinGroup code={CODE} />);

    await waitFor(() => expect(screen.getByText(/group order/i)).toBeDefined());
    expect(screen.queryByLabelText(/your name/i)).toBeNull();
  });
});
