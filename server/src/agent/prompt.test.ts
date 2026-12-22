/**
 * What the model is told about state it cannot see.
 *
 * Only the prose of each turn is persisted, never the tool transcript -- replaying tool results
 * every turn would cost more than the conversation is worth. So anything the model must know
 * across turns has to be restated in the system prompt, and these tests are the list of what that
 * is. Each one stands for a live turn that went wrong without it.
 */

import { describe, expect, it } from 'vitest';
import { analyzeMessage } from './clarify.js';
import { buildSystemPrompt } from './prompt.js';
import type { ResolvedProfile } from '../auth/users.js';

const profile: ResolvedProfile = {
  userId: 'u1',
  diet: 'veg',
  allergens: ['peanut'],
  defaultBudget: 400,
  addressLine: 'Flat 101, 1st Main, Bengaluru',
  city: 'Bengaluru',
  lat: 12.97,
  lng: 77.59,
  notes: '',
};

const analysis = analyzeMessage('make it two', {
  hasReferent: true,
  clarifyCount: 0,
  pendingConfirmationId: null,
});

const base = { profile, analysis, memory: [] as string[] };

describe('the cart is restated in the prompt', () => {
  const cart = {
    items: [{ dish_id: 'D1', name: 'Pani Puri (Special)', qty: 1, unit_price: 92 }],
    total: 121,
  };

  /*
   * A live turn: with a Rs 92 Pani Puri in the cart, "make it two" produced two Mysore Masala
   * Dosas at Rs 686. The referent logic was right -- it acted instead of asking "two of what?" --
   * but the model had never been told what the cart held, so it chose a dish of its own.
   */
  it('names the dish, its id and its quantity', () => {
    const p = buildSystemPrompt({ ...base, cart });
    expect(p).toContain('WHAT IS IN THE CART NOW');
    expect(p).toContain('Pani Puri (Special) (dish_id D1) x1 at Rs 92 each');
    expect(p).toContain('Total so far: Rs 121');
  });

  it('says to change the quantity rather than add the dish twice', () => {
    const p = buildSystemPrompt({ ...base, cart });
    expect(p).toContain('update_cart_item');
    expect(p).toMatch(/do NOT add_to_cart the same dish again/);
  });

  it('says nothing at all when the cart is empty', () => {
    expect(buildSystemPrompt({ ...base, cart: { items: [], total: 0 } })).not.toContain('WHAT IS IN THE CART NOW');
    expect(buildSystemPrompt({ ...base, cart: null })).not.toContain('WHAT IS IN THE CART NOW');
    expect(buildSystemPrompt(base)).not.toContain('WHAT IS IN THE CART NOW');
  });
});

describe('an offer Genie made itself is restated in the prompt', () => {
  const offered = { dish_id: 'D1', name: 'Pani Puri (Regular)', price: 92 };

  it('names the dish and its id so it can be added without searching again', () => {
    const p = buildSystemPrompt({ ...base, offered });
    expect(p).toContain('YOUR LAST OFFER');
    expect(p).toContain('Pani Puri (Regular) (dish_id D1) at Rs 92');
    expect(p).toMatch(/do not substitute a different dish/);
  });

  it('yields to a pending preview, which is the stronger referent', () => {
    const p = buildSystemPrompt({
      ...base,
      offered,
      pending: { confirmationId: 'cnf_abc', total: 121, highValue: false },
    });
    expect(p).toContain('PENDING PREVIEW');
    expect(p).not.toContain('YOUR LAST OFFER');
  });

  it('says nothing at all when there is no offer', () => {
    expect(buildSystemPrompt(base)).not.toContain('YOUR LAST OFFER');
  });
});
