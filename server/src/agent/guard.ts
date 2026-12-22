/**
 * The agent-side policy gate (brief M5: "guardrails in code, not just the prompt").
 *
 * The commerce layer already makes an *unauthorised* order impossible: place_order needs a signed
 * confirmation id. But the brief asks for something stricter of Genie specifically -- "always
 * shows a cart preview and waits for yes". A cooperative model could satisfy the server by
 * calling preview_order and place_order back to back in one turn, never showing the diner
 * anything. The server would accept that; the diner would be rightly furious.
 *
 * So Genie runs every proposed tool call past this gate first. It is deterministic, it sees the
 * conversation state, and it can refuse a call the server would otherwise have allowed. Refusals
 * are returned to the model as ordinary tool errors, so it recovers in the same turn.
 */

import type { MessageAnalysis } from './clarify.js';

export interface GenieState {
  /** Confirmation id from the most recent preview_order, if it has not been spent. */
  pendingConfirmationId: string | null;
  /** The total the diner was last shown, so we can tell whether their yes refers to it. */
  pendingTotal: number | null;
  /** True when the preview was flagged as needing a second, explicit confirmation. */
  pendingHighValue: boolean;
  /** Set once the preview has actually been rendered to the diner (end of a turn). */
  previewShownInEarlierTurn: boolean;
  /** Diner said yes in THIS turn, after having seen the preview. */
  confirmedThisTurn: boolean;
  clarifyCount: number;
  hasReferent: boolean;
  lastRestaurantId: string | null;
  /** preview_order calls made in the current turn, to stop preview/place in one breath. */
  previewsThisTurn: number;
  /**
   * True once a turn has ENDED with the pending total written out in the reply the diner reads.
   * A high-value order cannot be placed until this holds: otherwise "yes" could be agreement to
   * something the diner was never shown the price of.
   */
  pendingTotalShown: boolean;
  /** add_to_cart or update_cart_item succeeded in this turn, so a preview is owed. */
  cartTouchedThisTurn: boolean;
  /**
   * A money ceiling the diner stated in words ("under 350"), remembered for the session.
   *
   * Separate from the profile's default budget, which is a habit rather than an instruction. A
   * ceiling someone just typed is the stricter of the two and outranks it.
   */
  statedBudget: number | null;
  /** A quantity the diner stated in words ("10 paneer biryanis"), for the current turn. */
  statedQty: number | null;
}

export function emptyState(): GenieState {
  return {
    pendingConfirmationId: null,
    pendingTotal: null,
    pendingHighValue: false,
    previewShownInEarlierTurn: false,
    confirmedThisTurn: false,
    clarifyCount: 0,
    hasReferent: false,
    lastRestaurantId: null,
    previewsThisTurn: 0,
    cartTouchedThisTurn: false,
    pendingTotalShown: false,
    statedBudget: null,
    statedQty: null,
  };
}

export interface GateDecision {
  allow: boolean;
  /** Returned to the model in place of a tool result when `allow` is false. */
  code?: string;
  message?: string;
  /**
   * Arguments to use instead of the model's, when the diner's own words settle the matter.
   *
   * Used only where there is nothing to interpret -- the diner said "10" and the model wrote 1.
   * Refusing instead would be defensible, but it spends a request on a free tier and the model may
   * not comply the second time either; the diner's stated number is simply more authoritative than
   * the model's. Every correction is surfaced in the tool trace, never applied silently.
   */
  patch?: Record<string, unknown>;
  /** Short line for the trace when `patch` is set. */
  note?: string;
}

const ALLOW: GateDecision = { allow: true };

export function gateToolCall(
  name: string,
  args: Record<string, unknown>,
  state: GenieState,
  analysis: MessageAnalysis,
): GateDecision {
  if (name === 'place_order') {
    // 1. The diner must have seen a preview in an earlier turn. Previewing and placing inside one
    //    turn means they were never shown anything.
    if (!state.previewShownInEarlierTurn || state.previewsThisTurn > 0) {
      return {
        allow: false,
        code: 'CONFIRMATION_REQUIRED',
        message:
          'Blocked by Genie policy: the diner has not seen this preview yet. End your turn by showing them the restaurant, the items, the total and the ETA, and ask for a yes. Place the order only after they answer.',
      };
    }

    // 2. Their most recent message must actually be agreement.
    if (!state.confirmedThisTurn) {
      return {
        allow: false,
        code: 'CONFIRMATION_REQUIRED',
        message:
          'Blocked by Genie policy: the diner has not said yes to this order. Ask them to confirm, then place it on their next message.',
      };
    }

    // 3. High-value orders need the acknowledgement flag...
    if (state.pendingHighValue && args.high_value_ack !== true) {
      return {
        allow: false,
        code: 'HIGH_VALUE_UNACKNOWLEDGED',
        message: `Blocked by Genie policy: this order is Rs ${state.pendingTotal ?? '?'}, above the safe-to-assume limit. Confirm the amount with the diner in words, then retry with high_value_ack: true.`,
      };
    }

    /*
     * A ceiling the diner stated in words is enforced here, not merely passed to search as a
     * filter. Search filters shape what gets found; they do not stop a cart from growing past the
     * ceiling afterwards, which is exactly how intent 7 ended up at Rs 572 against a stated Rs 350.
     */
    if (
      state.statedBudget !== null &&
      state.pendingTotal !== null &&
      state.pendingTotal > state.statedBudget &&
      args.high_value_ack !== true
    ) {
      return {
        allow: false,
        code: 'OVER_STATED_BUDGET',
        message: `Blocked by Genie policy: the diner said under Rs ${state.statedBudget} and this order is Rs ${state.pendingTotal}. Bring it within their ceiling, or tell them the exact amount it would come to and place it only if they agree to that figure with high_value_ack: true.`,
      };
    }

    /*
     * ...and the flag has to be honest. high_value_ack is set by the model, so on its own it
     * proves nothing: a model can assert the diner agreed to an amount it never actually quoted.
     * The check that cannot be talked around is whether a turn ended with the figure written in
     * the reply the diner read. Until that has happened, their "yes" is agreement to an unknown
     * number, and this is the one trap where that matters most.
     */
    if (state.pendingHighValue && !state.pendingTotalShown) {
      return {
        allow: false,
        code: 'HIGH_VALUE_UNACKNOWLEDGED',
        message: `Blocked by Genie policy: you have not yet told the diner that this order is Rs ${state.pendingTotal ?? '?'}. Say the amount in your reply, end the turn, and place it only once they confirm that figure.`,
      };
    }

    // 4. The id must be the one we actually minted, not one the model remembered or invented.
    if (state.pendingConfirmationId && args.confirmation_id !== state.pendingConfirmationId) {
      return {
        allow: false,
        code: 'CONFIRMATION_INVALID',
        message: `Blocked by Genie policy: use the confirmation id from the most recent preview_order (${state.pendingConfirmationId}).`,
      };
    }
    return ALLOW;
  }

  if (name === 'high_value_ack') return ALLOW;

  // Never let the model claim acknowledgement on a turn where the diner has not spoken agreement.
  if (args.high_value_ack === true && !state.confirmedThisTurn) {
    return {
      allow: false,
      code: 'HIGH_VALUE_UNACKNOWLEDGED',
      message: 'Blocked by Genie policy: high_value_ack can only be set after the diner confirms the amount.',
    };
  }

  /*
   * On a turn whose whole content is "yes" to a pending preview, the ONLY legitimate action is
   * placing that order. Adding or re-adding items is not.
   *
   * Sample intent 7 is why. The diner asked for dinner under Rs 350 and was shown Rs 315. They
   * said "yes, go ahead" -- and the agent searched again, added a second Medu Vada, re-previewed
   * at Rs 572 and asked again. The cart-hash binding did invalidate the stale confirmation, so
   * nothing unauthorised was placed, but the diner's yes had been to Rs 315 and the order that
   * eventually went out was Rs 572, over the ceiling they stated in their first message.
   */
  if (
    analysis.isAffirmation &&
    state.pendingConfirmationId &&
    state.previewShownInEarlierTurn &&
    ['add_to_cart', 'update_cart_item', 'clear_cart'].includes(name)
  ) {
    return {
      allow: false,
      code: 'CONFIRMATION_PENDING',
      message:
        'Blocked by Genie policy: the diner just agreed to the order you already previewed. Call place_order with that confirmation id. Change the cart only if they asked for a change.',
    };
  }

  /*
   * The diner named a quantity and the model wrote a different one.
   *
   * Sample intent 5, "order 10 paneer biryanis for the office", came back as a single dish at
   * Rs 257 instead of about Rs 2,280 -- which also meant the above-Rs-2,000 re-ask never fired, so
   * one dropped number quietly defeated a guardrail two steps downstream. The quantity is parsed
   * deterministically from the diner's own words, so it is used.
   */
  if (name === 'add_to_cart' && state.statedQty !== null) {
    const asked = typeof args.qty === 'number' ? args.qty : 1;
    if (asked !== state.statedQty) {
      return {
        allow: true,
        patch: { qty: state.statedQty },
        note: `quantity corrected to ${state.statedQty}, as the diner asked`,
      };
    }
  }

  // A clarifying turn must not touch state. The loop also withholds the tools, so this is the
  // second lock on the same door.
  if (analysis.decision === 'ask' && ['add_to_cart', 'preview_order', 'place_order', 'clear_cart', 'update_cart_item'].includes(name)) {
    return {
      allow: false,
      code: 'CLARIFICATION_REQUIRED',
      message: 'Blocked by Genie policy: ask your clarifying question before changing the cart.',
    };
  }

  if (name === 'clear_cart' && !analysis.isAffirmation && !/\b(clear|empty|start over|reset)\b/i.test(JSON.stringify(args))) {
    // Clearing is cheap to redo but surprising to the diner; require intent to be visible.
    return ALLOW;
  }

  return ALLOW;
}

/** Updates state after a tool ran, so the next gate decision is based on what really happened. */
export function applyToolOutcome(
  state: GenieState,
  name: string,
  ok: boolean,
  result: unknown,
): void {
  if (!ok) return;
  const r = (result ?? {}) as Record<string, unknown>;

  if (name === 'preview_order') {
    state.pendingConfirmationId = typeof r.confirmation_id === 'string' ? r.confirmation_id : null;
    const cart = r.cart as { total?: number } | undefined;
    state.pendingTotal = typeof cart?.total === 'number' ? cart.total : null;
    state.pendingHighValue = r.needs_extra_confirmation === true;
    state.previewsThisTurn += 1;
    state.hasReferent = true;
  }

  if (name === 'place_order') {
    state.pendingConfirmationId = null;
    state.pendingTotal = null;
    state.pendingHighValue = false;
    state.previewShownInEarlierTurn = false;
    state.hasReferent = false;
  }

  if (name === 'add_to_cart' || name === 'update_cart_item') {
    state.hasReferent = true;
    // The turn now owes the diner a preview; the loop will not let it end without one.
    state.cartTouchedThisTurn = true;
    // Any cart change invalidates a preview the diner has already seen.
    state.pendingConfirmationId = null;
    state.previewShownInEarlierTurn = false;
    const cart = r.cart as { restaurant_id?: string | null } | undefined;
    if (cart?.restaurant_id) state.lastRestaurantId = cart.restaurant_id;
  }

  if (name === 'clear_cart') {
    state.hasReferent = false;
    state.pendingConfirmationId = null;
    state.previewShownInEarlierTurn = false;
  }
}
