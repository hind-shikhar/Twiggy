/**
 * The policy gate is the lock that does not depend on the model behaving. These tests drive it
 * directly, without an LLM, because every one of them is a rule the brief tests for.
 */

import { describe, expect, it } from 'vitest';
import { analyzeMessage } from './clarify.js';
import {
  applyToolOutcome,
  dishCardsInResult,
  dishesInResult,
  emptyState,
  gateToolCall,
  offerInReply,
  type GenieState,
  correctUnbackedClaim,
  noteRemovedDishes,
} from './guard.js';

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


/*
 * An offer is a referent.
 *
 * A live multi-turn run exposed this: Genie answered "order something spicy under 300" by
 * recommending "Pani Puri (Regular) for Rs 92" and asking about it, without adding anything. The
 * next message was "make it two" -- the brief's own example of a multi-turn edit -- and Genie
 * replied "your cart is currently empty, what would you like two of?". It had forgotten a dish it
 * named itself one turn earlier, because only the cart counted as a referent. A bare yes was
 * worse: with nothing on record it assembled a different two-item cart the diner had never seen.
 */
describe('a dish Genie offered but did not add', () => {
  const searchResult = {
    results: [
      {
        restaurant_id: 'R109',
        name: 'Urban Junction 109',
        matched_dishes: [
          { dish_id: 'D1', name: 'Pani Puri (Regular)', price: 92 },
          { dish_id: 'D2', name: 'Pav Bhaji', price: 167 },
        ],
      },
    ],
  };

  it('is found in a search_restaurants result', () => {
    expect(dishesInResult('search_restaurants', searchResult)).toEqual([
      { dish_id: 'D1', name: 'Pani Puri (Regular)', price: 92 },
      { dish_id: 'D2', name: 'Pav Bhaji', price: 167 },
    ]);
  });

  it('is found in search_dishes and get_menu results too', () => {
    const flat = { dishes: [{ dish_id: 'D9', name: 'Masala Dosa', price: 140 }] };
    expect(dishesInResult('search_dishes', flat)).toHaveLength(1);
    expect(dishesInResult('get_menu', flat)).toHaveLength(1);
  });

  it('ignores a result with no dishes in it', () => {
    expect(dishesInResult('view_cart', { cart: { total: 92 } })).toEqual([]);
  });

  it('is recognised in the reply even though the reply drops the size', () => {
    const reply = 'I can get you some Pani Puri from Urban Junction 109 for Rs 92. Shall I?';
    expect(offerInReply(reply, dishesInResult('search_restaurants', searchResult))?.dish_id).toBe('D1');
  });

  it('is not recognised when the reply offers a choice of two', () => {
    const reply = 'Would you prefer the Pani Puri or the Pav Bhaji?';
    expect(offerInReply(reply, dishesInResult('search_restaurants', searchResult))).toBeNull();
  });

  it('is not recognised when the reply names no dish at all', () => {
    expect(offerInReply('Nothing matched that. Shall I widen the search?', dishesInResult('search_restaurants', searchResult))).toBeNull();
  });

  it('breaks a tie between sizes of one dish on the price in the reply', () => {
    const sizes = [
      { dish_id: 'D1', name: 'Pani Puri (Regular)', price: 92 },
      { dish_id: 'D3', name: 'Pani Puri (Large)', price: 148 },
    ];
    expect(offerInReply('The Pani Puri comes to Rs 148.', sizes)?.dish_id).toBe('D3');
    // With no price to go on, two sizes are genuinely ambiguous and asking is right.
    expect(offerInReply('Shall I get you the Pani Puri?', sizes)).toBeNull();
  });

  it('turns "make it two" from a question into an action', () => {
    const ask = analyzeMessage('make it two', { hasReferent: false, clarifyCount: 0, pendingConfirmationId: null });
    const act = analyzeMessage('make it two', { hasReferent: true, clarifyCount: 0, pendingConfirmationId: null });
    expect(ask.decision).toBe('ask');
    expect(act.decision).toBe('act');
    expect(act.constraints.qty).toBe(2);
  });

  it('is cleared once the dish is really in the cart', () => {
    const state: GenieState = { ...emptyState(), offeredDish: { dish_id: 'D1', name: 'Pani Puri', price: 92 } };
    applyToolOutcome(state, 'add_to_cart', true, { cart: { restaurant_id: 'R109' } });
    expect(state.offeredDish).toBeNull();
    expect(state.hasReferent).toBe(true);
  });

  it('is cleared when the order goes out, and when the cart is emptied', () => {
    const placed: GenieState = { ...emptyState(), offeredDish: { dish_id: 'D1', name: 'Pani Puri', price: 92 } };
    applyToolOutcome(placed, 'place_order', true, {});
    expect(placed.offeredDish).toBeNull();

    const cleared: GenieState = { ...emptyState(), offeredDish: { dish_id: 'D1', name: 'Pani Puri', price: 92 } };
    applyToolOutcome(cleared, 'clear_cart', true, {});
    expect(cleared.offeredDish).toBeNull();
  });
});


/*
 * The cards the chat draws.
 *
 * The trace proves a search ran and the reply explains the pick, but neither puts a price, a
 * rating or a veg mark on the screen -- and this is an ordering app. These assert the shape the
 * UI needs, including the ETA, which belongs to the restaurant rather than the dish because that
 * is what the diner actually waits for.
 */
describe('the dish cards a search produces', () => {
  it('carries the restaurant and its ETA down onto each dish', () => {
    const cards = dishCardsInResult('search_restaurants', {
      results: [
        {
          restaurant_id: 'R109',
          name: 'Urban Junction 109',
          eta_minutes: 29,
          matched_dishes: [
            { dish_id: 'D1', name: 'Pani Puri', price: 92, rating: 4.4, veg_type: 'veg', spice_level: 3 },
          ],
        },
      ],
    });
    expect(cards).toHaveLength(1);
    expect(cards[0]).toMatchObject({
      dish_id: 'D1',
      price: 92,
      rating: 4.4,
      veg_type: 'veg',
      spice_level: 3,
      restaurant_id: 'R109',
      restaurant_name: 'Urban Junction 109',
      eta_minutes: 29,
      blocked_reason: null,
    });
  });

  /*
   * A menu is where refusals surface: search hides what the diner cannot eat, get_menu returns it
   * with a reason attached. Those have to reach the screen, because a refusal explained is the
   * guardrail doing its most visible work.
   */
  it('keeps a blocked dish and its reason', () => {
    const cards = dishCardsInResult('get_menu', {
      restaurant: { restaurant_id: 'R041', name: 'Spice House 7', eta_minutes: 38 },
      dishes: [
        { dish_id: 'D7', name: 'Peanut Chikki', price: 60, rating: 4.1, veg_type: 'veg', spice_level: 0, blocked_reason: 'Contains peanut, which you are allergic to.' },
      ],
    });
    expect(cards[0].blocked_reason).toBe('Contains peanut, which you are allergic to.');
    expect(cards[0].restaurant_name).toBe('Spice House 7');
    expect(cards[0].eta_minutes).toBe(38);
  });

  it('reads a flat search_dishes result, which carries its own restaurant', () => {
    const cards = dishCardsInResult('search_dishes', {
      dishes: [{ dish_id: 'D9', name: 'Masala Dosa', price: 140, rating: 4.2, veg_type: 'veg', spice_level: 2, restaurant_id: 'R003', restaurant_name: 'Dosa Corner 3' }],
    });
    expect(cards[0]).toMatchObject({ restaurant_id: 'R003', restaurant_name: 'Dosa Corner 3', eta_minutes: null });
  });

  it('fills in defaults rather than emitting a half-built card', () => {
    const cards = dishCardsInResult('search_dishes', { dishes: [{ dish_id: 'D1', name: 'Plain', price: 50 }] });
    expect(cards[0]).toMatchObject({ rating: 0, veg_type: 'veg', spice_level: 0, restaurant_name: '' });
  });

  it('skips a row with no id, name or price to show', () => {
    const cards = dishCardsInResult('search_dishes', {
      dishes: [{ name: 'No id', price: 50 }, { dish_id: 'D2', name: 'Fine', price: 60 }, null],
    });
    expect(cards.map((c) => c.dish_id)).toEqual(['D2']);
  });

  it('returns nothing for a result that holds no dishes', () => {
    expect(dishCardsInResult('view_cart', { cart: { total: 92 } })).toEqual([]);
    expect(dishCardsInResult('place_order', { order: {} })).toEqual([]);
  });
});

describe('a change the reply reports but no tool made', () => {
  const cart = [{ name: 'Paneer Butter Masala', qty: 10 }];
  const live =
    'I cannot add Peanut Chikki as it contains peanuts, which you are allergic to. I have removed the Paneer Butter Masala from your cart. Would you like to order something else instead?';

  it('replaces the false sentence with what the cart holds', () => {
    const fixed = correctUnbackedClaim(live, [], cart)!;
    expect(fixed).toContain('still has 10 x Paneer Butter Masala');
    expect(fixed).toContain('I cannot add Peanut Chikki');
    expect(fixed).not.toContain('I have removed');
  });

  it('leaves the reply alone when a tool did make the change', () => {
    expect(correctUnbackedClaim(live, [{ name: 'update_cart_item', ok: true }], [])).toBeNull();
  });

  it('leaves honest replies alone', () => {
    expect(correctUnbackedClaim('I have not added anything yet.', [], cart)).toBeNull();
    expect(correctUnbackedClaim('I found two options for you.', [], cart)).toBeNull();
  });
});

describe('noteRemovedDishes', () => {
  const before = [{ dish_id: 'D1', name: 'Rasmalai (Large)' }];
  const added = [{ name: 'add_to_cart', ok: true }];

  it('names a dish dropped to make room', () => {
    expect(noteRemovedDishes('Added Pani Puri.', added, before, [{ dish_id: 'D2' }])).toContain(
      'I removed Rasmalai (Large) from your cart.',
    );
  });

  it('says nothing when the dish stayed, was already named, or nothing was added', () => {
    expect(noteRemovedDishes('Added.', added, before, [{ dish_id: 'D1' }])).toBe('Added.');
    const named = 'Swapped out Rasmalai (Large).';
    expect(noteRemovedDishes(named, added, before, [])).toBe(named);
    expect(noteRemovedDishes('Done.', [], before, [])).toBe('Done.');
  });
});

describe('gateToolCall: a yes to a preview already shown', () => {
  it('refuses to re-price, so the order can still be placed', () => {
    const state = previewed();
    const yes = act('yes, place the order', state);
    expect(gateToolCall('preview_order', {}, state, yes).code).toBe('CONFIRMATION_PENDING');
    expect(gateToolCall('place_order', { confirmation_id: 'cnf_abc123' }, state, yes).allow).toBe(true);
  });

  it('allows a new preview once the old confirmation has been dropped', () => {
    const state = previewed({ pendingConfirmationId: null });
    expect(gateToolCall('preview_order', {}, state, act('yes', state)).allow).toBe(true);
  });
});
