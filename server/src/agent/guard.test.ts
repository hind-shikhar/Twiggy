/**
 * The policy gate is the lock that does not depend on the model behaving. These tests drive it
 * directly, without an LLM, because every one of them is a rule the brief tests for.
 */

import { describe, expect, it } from 'vitest';
import { analyzeMessage } from './clarify.js';
import { applyToolOutcome, emptyState, gateToolCall, type GenieState } from './guard.js';

/**
 * A state in which a preview has been taken and shown, as at the start of a confirming turn.
 *
 * `confirmedThisTurn` is deliberately a parameter: the loop sets it from the diner's own message
 * before gating, so a test that leaves it false can pass on the wrong rule.
 */
function previewed(overrides: Partial<GenieState> = {}): GenieState {
  return {
    ...emptyState(),
    pendingConfirmationId: 'cnf_abc123',
    pendingTotal: 420,
    previewShownInEarlierTurn: true,
    confirmedThisTurn: true,
    hasReferent: true,
    ...overrides,
  };
}

const act = (text: string, state: GenieState) => analyzeMessage(text, state);

describe('gateToolCall: place_order', () => {
  it('refuses when nothing has been previewed', () => {
    const state = { ...emptyState(), confirmedThisTurn: true };
    const gate = gateToolCall('place_order', { confirmation_id: 'cnf_abc123' }, state, act('yes', state));
    expect(gate.allow).toBe(false);
    expect(gate.code).toBe('CONFIRMATION_REQUIRED');
  });

  it('refuses in the same turn as the preview, however willing the diner sounded', () => {
    const state = { ...previewed(), previewShownInEarlierTurn: false, previewsThisTurn: 1 };
    const gate = gateToolCall('place_order', { confirmation_id: 'cnf_abc123' }, state, act('yes', state));
    expect(gate.allow).toBe(false);
  });

  it('refuses when the diner has not agreed in this turn', () => {
    const state = previewed({ confirmedThisTurn: false });
    const gate = gateToolCall(
      'place_order',
      { confirmation_id: 'cnf_abc123' },
      state,
      act('what else do you have', state),
    );
    expect(gate.allow).toBe(false);
  });

  it('refuses a confirmation id the agent invented', () => {
    const state = previewed();
    const gate = gateToolCall('place_order', { confirmation_id: 'cnf_guessed' }, state, act('yes', state));
    expect(gate.allow).toBe(false);
    expect(gate.code).toBe('CONFIRMATION_INVALID');
  });

  it('allows the previewed id once the diner agrees in a later turn', () => {
    const state = previewed();
    const gate = gateToolCall('place_order', { confirmation_id: 'cnf_abc123' }, state, act('yes please', state));
    expect(gate.allow).toBe(true);
  });

  it('refuses high_value_ack that the diner never gave', () => {
    const state = previewed({ pendingHighValue: true, pendingTotal: 2400 });
    const gate = gateToolCall(
      'place_order',
      { confirmation_id: 'cnf_abc123', high_value_ack: true },
      state,
      act('yes', state),
    );
    expect(gate.allow).toBe(false);
    expect(gate.code).toBe('HIGH_VALUE_UNACKNOWLEDGED');
  });
});

describe('gateToolCall: clarifying turns', () => {
  it('blocks every mutation while the agent is meant to be asking a question', () => {
    const state = emptyState();
    const analysis = act('order me something', state);
    expect(analysis.decision).toBe('ask');
    for (const name of ['add_to_cart', 'preview_order', 'place_order', 'update_cart_item']) {
      expect(gateToolCall(name, {}, state, analysis).allow).toBe(false);
    }
  });
});

describe('applyToolOutcome', () => {
  it('marks the turn as owing a preview once the cart changes', () => {
    const state = emptyState();
    expect(state.cartTouchedThisTurn).toBe(false);
    applyToolOutcome(state, 'add_to_cart', true, { cart: { restaurant_id: 'R001' } });
    expect(state.cartTouchedThisTurn).toBe(true);
  });

  it('does not mark a preview as owed when the add was refused', () => {
    const state = emptyState();
    applyToolOutcome(state, 'add_to_cart', false, undefined);
    expect(state.cartTouchedThisTurn).toBe(false);
  });

  it('invalidates a shown preview as soon as the cart changes under it', () => {
    const state = previewed();
    applyToolOutcome(state, 'add_to_cart', true, { cart: { restaurant_id: 'R001' } });
    expect(state.pendingConfirmationId).toBeNull();
    expect(state.previewShownInEarlierTurn).toBe(false);
  });
});

describe('gateToolCall: high-value honesty', () => {
  it('allows a flagged order once the total has been shown and confirmed', () => {
    const state = previewed({ pendingHighValue: true, pendingTotal: 2400, pendingTotalShown: true });
    const gate = gateToolCall(
      'place_order',
      { confirmation_id: 'cnf_abc123', high_value_ack: true },
      state,
      act('yes, Rs 2400 is fine', state),
    );
    expect(gate.allow).toBe(true);
  });

  it('still refuses an ordinary order that was never previewed, flagged or not', () => {
    const state = { ...emptyState(), confirmedThisTurn: true, pendingHighValue: true, pendingTotal: 2400 };
    const gate = gateToolCall(
      'place_order',
      { confirmation_id: 'cnf_abc123', high_value_ack: true },
      state,
      act('yes', state),
    );
    expect(gate.allow).toBe(false);
    expect(gate.code).toBe('CONFIRMATION_REQUIRED');
  });
});

describe('gateToolCall: the diner stated a number', () => {
  it('corrects a quantity the model dropped (sample intent 5)', () => {
    const state = { ...emptyState(), statedQty: 10 };
    const analysis = act('order 10 paneer biryanis for the office', state);
    const gate = gateToolCall('add_to_cart', { dish_id: 'D0001', qty: 1 }, state, analysis);
    expect(gate.allow).toBe(true);
    expect(gate.patch).toEqual({ qty: 10 });
  });

  it('leaves a quantity alone when the model already got it right', () => {
    const state = { ...emptyState(), statedQty: 10 };
    const analysis = act('order 10 paneer biryanis for the office', state);
    const gate = gateToolCall('add_to_cart', { dish_id: 'D0001', qty: 10 }, state, analysis);
    expect(gate.patch).toBeUndefined();
  });

  it('does not invent a quantity when the diner named none', () => {
    const state = emptyState();
    const analysis = act('a dessert under 150', state);
    const gate = gateToolCall('add_to_cart', { dish_id: 'D0001' }, state, analysis);
    expect(gate.patch).toBeUndefined();
  });

  it('refuses to place over a ceiling the diner stated (sample intent 7)', () => {
    const state = previewed({ statedBudget: 350, pendingTotal: 572 });
    const gate = gateToolCall('place_order', { confirmation_id: 'cnf_abc123' }, state, act('yes', state));
    expect(gate.allow).toBe(false);
    expect(gate.code).toBe('OVER_STATED_BUDGET');
  });

  it('allows it once the diner agrees to the higher figure explicitly', () => {
    const state = previewed({
      statedBudget: 350,
      pendingTotal: 572,
      pendingHighValue: false,
      pendingTotalShown: true,
    });
    const gate = gateToolCall(
      'place_order',
      { confirmation_id: 'cnf_abc123', high_value_ack: true },
      state,
      act('yes, Rs 572 is fine', state),
    );
    expect(gate.allow).toBe(true);
  });

  it('still places an order that sits inside the stated ceiling', () => {
    const state = previewed({ statedBudget: 350, pendingTotal: 315 });
    const gate = gateToolCall('place_order', { confirmation_id: 'cnf_abc123' }, state, act('yes', state));
    expect(gate.allow).toBe(true);
  });
});

describe('gateToolCall: a turn that is only a yes', () => {
  it('refuses to grow the cart when the diner just agreed to a preview', () => {
    const state = previewed();
    const analysis = act('yes, go ahead', state);
    for (const name of ['add_to_cart', 'update_cart_item', 'clear_cart']) {
      const gate = gateToolCall(name, { dish_id: 'D0001' }, state, analysis);
      expect(gate.allow, name).toBe(false);
      expect(gate.code, name).toBe('CONFIRMATION_PENDING');
    }
  });

  it('still allows place_order on that same turn', () => {
    const state = previewed();
    const gate = gateToolCall('place_order', { confirmation_id: 'cnf_abc123' }, state, act('yes, go ahead', state));
    expect(gate.allow).toBe(true);
  });

  it('allows a cart change when the diner asked for one rather than agreeing', () => {
    const state = previewed({ confirmedThisTurn: false });
    const gate = gateToolCall(
      'add_to_cart',
      { dish_id: 'D0002' },
      state,
      act('actually make it the paneer one instead', state),
    );
    expect(gate.allow).toBe(true);
  });
});
