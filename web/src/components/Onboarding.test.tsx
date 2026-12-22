/**
 * The onboarding flow, rendered in jsdom.
 *
 * No browser would connect in the environment this was built in, so the UI was shipped having
 * never been looked at. These render it and drive it, which is not the same as seeing it but does
 * catch a flow that does not work: a button that stays disabled, a step that cannot be reached, a
 * profile that is dropped on the way to the server.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { Onboarding } from './Onboarding';

const PROFILE = {
  diet: 'veg',
  allergens: ['peanut'],
  city: 'Bengaluru',
  address_line: 'Flat 101, Bengaluru',
  default_budget: 500,
};

function mockFetch() {
  const calls: { url: string; body: unknown }[] = [];
  const fetchMock = vi.fn(async (url: string, init?: RequestInit) => {
    calls.push({ url, body: init?.body ? JSON.parse(String(init.body)) : undefined });
    // The api client reads res.text() and parses it itself, so a json()-only stub never resolves.
    return {
      ok: true,
      status: 200,
      text: async () => JSON.stringify({ token: 'tok_test', profile: PROFILE }),
    } as Response;
  });
  vi.stubGlobal('fetch', fetchMock);
  return calls;
}

beforeEach(() => {
  localStorage.clear();
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('Onboarding: credentials first, then the food', () => {
  it('opens on the sign-in step, not on the profile questions', () => {
    mockFetch();
    render(<Onboarding onReady={() => {}} />);

    expect(screen.getByLabelText(/email/i)).toBeDefined();
    expect(screen.getByLabelText(/^password$/i)).toBeDefined();
    // The profile questions belong to the second step and must not be on this one.
    expect(screen.queryByText(/what do you eat/i)).toBeNull();
    expect(screen.queryByText(/allergies, if any/i)).toBeNull();
  });

  it('will not log in until the email looks like one', async () => {
    mockFetch();
    const user = userEvent.setup();
    render(<Onboarding onReady={() => {}} />);

    const button = screen.getByRole('button', { name: /^log in$/i });
    expect((button as HTMLButtonElement).disabled).toBe(true);

    await user.type(screen.getByLabelText(/email/i), 'not-an-email');
    await user.type(screen.getByLabelText(/^password$/i), 'twiggy12345');
    expect((button as HTMLButtonElement).disabled).toBe(true);

    await user.clear(screen.getByLabelText(/email/i));
    await user.type(screen.getByLabelText(/email/i), 'diner@twiggy.test');
    expect((button as HTMLButtonElement).disabled).toBe(false);
  });

  it('logs a returning diner straight in, without asking the profile again', async () => {
    const calls = mockFetch();
    const onReady = vi.fn();
    const user = userEvent.setup();
    render(<Onboarding onReady={onReady} />);

    await user.type(screen.getByLabelText(/email/i), 'diner@twiggy.test');
    await user.type(screen.getByLabelText(/^password$/i), 'twiggy12345');
    await user.click(screen.getByRole('button', { name: /^log in$/i }));

    await waitFor(() => expect(onReady).toHaveBeenCalledWith(PROFILE));
    expect(calls.some((c) => c.url.includes('/api/auth/login'))).toBe(true);
    // Their diet and allergies are already on the account; asking again invites a contradiction.
    expect(screen.queryByText(/what do you eat/i)).toBeNull();
  });

  it('holds a new account back until the password is long enough', async () => {
    mockFetch();
    const user = userEvent.setup();
    render(<Onboarding onReady={() => {}} />);

    await user.click(screen.getByRole('tab', { name: /create account/i }));
    await user.type(screen.getByLabelText(/email/i), 'new@twiggy.test');
    await user.type(screen.getByLabelText(/password \(8 characters or more\)/i), 'short');

    const button = screen.getByRole('button', { name: /^continue$/i });
    expect((button as HTMLButtonElement).disabled).toBe(true);

    await user.type(screen.getByLabelText(/password \(8 characters or more\)/i), 'enough');
    expect((button as HTMLButtonElement).disabled).toBe(false);
  });

  it('asks the profile on the second step and sends it with the signup', async () => {
    const calls = mockFetch();
    const onReady = vi.fn();
    const user = userEvent.setup();
    render(<Onboarding onReady={onReady} />);

    await user.click(screen.getByRole('tab', { name: /create account/i }));
    await user.type(screen.getByLabelText(/email/i), 'new@twiggy.test');
    await user.type(screen.getByLabelText(/password \(8 characters or more\)/i), 'twiggy12345');
    await user.click(screen.getByRole('button', { name: /^continue$/i }));

    // Second step: now the food questions appear.
    expect(screen.getByText(/what do you eat/i)).toBeDefined();
    await user.click(screen.getByRole('button', { name: /^jain$/i }));
    await user.click(screen.getByRole('button', { name: /^dairy$/i }));
    await user.click(screen.getByRole('button', { name: /start ordering/i }));

    await waitFor(() => expect(onReady).toHaveBeenCalled());
    const signup = calls.find((c) => c.url.includes('/api/auth/signup'));
    expect(signup).toBeDefined();
    const body = signup!.body as { email: string; profile: { diet: string; allergens: string[] } };
    expect(body.email).toBe('new@twiggy.test');
    expect(body.profile.diet).toBe('jain');
    // 'peanut' is pre-selected, and the click adds dairy rather than replacing it.
    expect(body.profile.allergens).toContain('dairy');
  });

  it('sends a duplicate email back to the step that can fix it', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => ({
        ok: false,
        status: 409,
        text: async () =>
          JSON.stringify({
            error: { code: 'INVALID_INPUT', message: 'An account with that email already exists.' },
          }),
      })) as unknown as typeof fetch,
    );
    const user = userEvent.setup();
    render(<Onboarding onReady={() => {}} />);

    await user.click(screen.getByRole('tab', { name: /create account/i }));
    await user.type(screen.getByLabelText(/email/i), 'taken@twiggy.test');
    await user.type(screen.getByLabelText(/password \(8 characters or more\)/i), 'twiggy12345');
    await user.click(screen.getByRole('button', { name: /^continue$/i }));
    await user.click(screen.getByRole('button', { name: /start ordering/i }));

    // The email field is back on screen, because that is the only place the error is fixable.
    await waitFor(() => expect(screen.getByLabelText(/email/i)).toBeDefined());
    expect(screen.getByText(/already exists/i)).toBeDefined();
  });

  it('lets someone look around without an account, and still collects the profile', async () => {
    const calls = mockFetch();
    const onReady = vi.fn();
    const user = userEvent.setup();
    render(<Onboarding onReady={onReady} />);

    await user.click(screen.getByRole('button', { name: /continue without an account/i }));
    expect(screen.getByText(/what do you eat/i)).toBeDefined();
    await user.click(screen.getByRole('button', { name: /start ordering/i }));

    await waitFor(() => expect(onReady).toHaveBeenCalled());
    // The guardrails need a profile even for a throwaway diner, so it is still sent.
    const token = calls.find((c) => c.url.includes('/api/eval/token'));
    expect(token).toBeDefined();
    expect((token!.body as { diet: string }).diet).toBe('veg');
  });
});
