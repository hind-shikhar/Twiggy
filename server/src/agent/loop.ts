/**
 * Genie's tool-calling loop (brief M4, G1).
 *
 * Runs on the same tool core the MCP endpoint exposes, so there is no behaviour that is true of
 * one and not the other. Emits a typed event per step, which the web app renders as a live trace
 * and the eval harness records as a transcript.
 */

import { zodToJsonSchema } from 'zod-to-json-schema';
import { prisma, parseJson } from '../db.js';
import { allClosedNotice } from '../domain/geo.js';
import { env } from '../env.js';
import { callTool, contextFor, TOOLS, type ToolContext } from '../tools/index.js';
import { loadProfile } from '../auth/users.js';
import { analyzeMessage, clarificationBrief, ORDER_REQUEST, type MessageAnalysis } from './clarify.js';
import {
  applyToolOutcome,
  correctUnbackedClaim,
  dishCardsInResult,
  dishesInResult,
  emptyState,
  noteRemovedDishes,
  gateToolCall,
  offerInReply,
  type DishCard,
  type GenieState,
  type OfferedDish,
} from './guard.js';
import { recallPreferences } from './memory.js';
import { buildSystemPrompt, FINAL_TURN_NUDGE } from './prompt.js';
import { stripReasoning, trimEchoedTail } from './reasoning.js';
import { buildFallbackChain, buildProvider } from './providers/index.js';
import { LlmError, type LlmMessage, type LlmProvider, type LlmToolDef } from './providers/types.js';

// ---------------------------------------------------------------------------
// Events
// ---------------------------------------------------------------------------

export type GenieEvent =
  | { type: 'turn_start'; decision: 'ask' | 'act'; rationale: string; constraints: unknown }
  | { type: 'status'; text: string }
  | { type: 'text_delta'; delta: string }
  | { type: 'tool_call'; id: string; name: string; args: Record<string, unknown> }
  | {
      type: 'tool_result';
      id: string;
      name: string;
      ok: boolean;
      summary: string;
      code?: string;
      durationMs: number;
    }
  /** The dishes a search turned up, so the chat can show the food and not just talk about it. */
  | { type: 'results'; dishes: DishCard[]; query: Record<string, unknown> }
  | { type: 'cart'; cart: unknown }
  | { type: 'preview'; preview: unknown }
  | { type: 'order'; order: unknown }
  | { type: 'message'; text: string }
  | {
      type: 'done';
      stats: {
        toolCalls: number;
        steps: number;
        latencyMs: number;
        inputTokens: number;
        outputTokens: number;
        costInr: number;
        model: string;
        decision: 'ask' | 'act';
      };
    }
  | { type: 'error'; message: string };

export type Emit = (e: GenieEvent) => void;

// ---------------------------------------------------------------------------
// Tool schemas for the model
// ---------------------------------------------------------------------------

/**
 * Providers validate tool schemas against JSON Schema draft 2020-12, which is stricter than what
 * several generators emit. Two incompatibilities show up in practice and both are fixed here:
 *
 *   - draft-4 style `exclusiveMinimum: true` alongside `minimum: 0` (zod's `.positive()` via the
 *     openApi/openAi targets). 2020-12 wants `exclusiveMinimum: 0` and nothing else.
 *   - `$schema` and `$ref` left in a nested position.
 *
 * Groq rejects the whole request with a 400 when either is present, so this runs over every
 * generated schema rather than being patched per tool.
 */
function normaliseJsonSchema(node: unknown): unknown {
  if (Array.isArray(node)) return node.map(normaliseJsonSchema);
  if (!node || typeof node !== 'object') return node;

  const src = node as Record<string, unknown>;
  const out: Record<string, unknown> = {};

  for (const [key, value] of Object.entries(src)) {
    if (key === '$schema') continue;
    if (key === 'exclusiveMinimum' && typeof value === 'boolean') {
      if (value && typeof src.minimum === 'number') out.exclusiveMinimum = src.minimum;
      continue;
    }
    if (key === 'exclusiveMaximum' && typeof value === 'boolean') {
      if (value && typeof src.maximum === 'number') out.exclusiveMaximum = src.maximum;
      continue;
    }
    // When the bound became exclusive, the inclusive twin must go or both apply at once.
    if (key === 'minimum' && src.exclusiveMinimum === true) continue;
    if (key === 'maximum' && src.exclusiveMaximum === true) continue;
    out[key] = normaliseJsonSchema(value);
  }

  return out;
}

/**
 * Some models answer a tool-calling request by *describing* the call in prose instead of emitting
 * it: `<tool_call><function=search_dishes><parameter=city>Delhi</parameter></function>`. The API
 * reports no tool calls, so the loop sees a plain text reply, has nothing to execute, and the
 * diner gets a wall of pseudo-XML. Observed from qwen3.8-27b on Groq, which does not support
 * native tool calls there at all.
 *
 * This is not something a prompt fixes, so it is detected and treated like any other model that
 * cannot do the job: fail over to the fallback, and if there is none, say so plainly.
 */
const TEXTUAL_TOOL_CALL = /<\s*(tool_call|function\s*=|invoke\s+name=)|"?function_call"?\s*:/i;

/** The slice of preview_order's output the closing line is built from. */
interface PreviewShape {
  cart?: {
    items?: { name?: string; qty?: number }[];
    total?: number;
    restaurant_name?: string | null;
  };
  eta_minutes?: number | null;
  needs_extra_confirmation?: boolean;
}

/** JSON Schema is generated once: it is identical for every user and every request. */
const TOOL_DEFS: LlmToolDef[] = TOOLS.filter((t) => t.exposeToAgent !== false).map((t) => {
  const schema = normaliseJsonSchema(
    zodToJsonSchema(t.input, { target: 'jsonSchema7', $refStrategy: 'none' }),
  ) as Record<string, unknown>;
  return {
    name: t.name,
    description: t.modelDescription ?? t.description,
    parameters: {
      type: 'object',
      properties: (schema.properties as Record<string, unknown>) ?? {},
      required: (schema.required as string[]) ?? [],
      // Small models invent arguments; refusing extras keeps the validator's message short.
      additionalProperties: false,
    },
  };
});

/**
 * Trims tool output before it goes back to the model. A 25-dish menu is 4,000 tokens the model
 * does not need, and long contexts are where small models start hallucinating dish ids.
 */
function compactForModel(name: string, result: unknown): unknown {
  const r = result as Record<string, unknown>;
  if (name === 'search_restaurants' && Array.isArray(r?.results)) {
    return {
      ...r,
      notes: r.notes,
      relaxed: r.relaxed,
      results: (r.results as Record<string, unknown>[]).slice(0, 4).map((x) => ({
        restaurant_id: x.restaurant_id,
        name: x.name,
        rating: x.rating,
        eta_minutes: x.eta_minutes,
        dishes: (x.matched_dishes as Record<string, unknown>[] | undefined)
          ?.slice(0, 3)
          .map((d) => `${String(d.dish_id)} ${String(d.name)} Rs${String(d.price)} spice${String(d.spice_level)}`),
      })),
      count: r.count,
      applied_profile: undefined,
    };
  }
  if (name === 'get_menu' && Array.isArray(r?.dishes)) {
    return {
      ...r,
      restaurant: {
        restaurant_id: (r.restaurant as Record<string, unknown>)?.restaurant_id,
        name: (r.restaurant as Record<string, unknown>)?.name,
        eta_minutes: (r.restaurant as Record<string, unknown>)?.eta_minutes,
      },
      can_order_now: r.can_order_now,
      closed_reason: r.closed_reason,
      dishes: (r.dishes as Record<string, unknown>[]).slice(0, 12).map((d) =>
        d.blocked_reason
          ? `${String(d.dish_id)} ${String(d.name)} BLOCKED: ${String(d.blocked_reason)}`
          : `${String(d.dish_id)} ${String(d.name)} Rs${String(d.price)} spice${String(d.spice_level)}`,
      ),
    };
  }
  if (name === 'search_dishes' && Array.isArray(r?.dishes)) {
    return {
      count: r.count,
      dishes: (r.dishes as Record<string, unknown>[])
        .slice(0, 8)
        .map((d) => `${String(d.dish_id)} ${String(d.name)} Rs${String(d.price)} spice${String(d.spice_level)} @${String(d.restaurant_id)}`),
    };
  }
  // A cart or preview is small and every field of it matters, so these pass through whole.
  return result;
}

/** One human line per tool result, for the visible trace in the UI. */
function summarise(name: string, ok: boolean, result: unknown, errorMessage?: string): string {
  if (!ok) return errorMessage ?? 'failed';
  const r = (result ?? {}) as Record<string, unknown>;
  switch (name) {
    case 'search_restaurants':
      return `${r.count ?? 0} restaurant(s) matched`;
    case 'search_dishes':
      return `${r.count ?? 0} dish(es) matched`;
    case 'get_menu': {
      const restaurant = r.restaurant as { name?: string } | undefined;
      return `${restaurant?.name ?? 'menu'}: ${r.safe_count ?? 0} available, ${r.blocked_count ?? 0} blocked`;
    }
    case 'add_to_cart': {
      const added = r.added as { name?: string; qty?: number } | undefined;
      const cart = r.cart as { total?: number } | undefined;
      return `added ${added?.qty ?? 1} x ${added?.name ?? '?'} (cart Rs ${cart?.total ?? 0})`;
    }
    case 'update_cart_item': {
      const cart = r.cart as { item_count?: number; total?: number } | undefined;
      return `cart now ${cart?.item_count ?? 0} item(s), Rs ${cart?.total ?? 0}`;
    }
    case 'view_cart': {
      const cart = r.cart as { item_count?: number; total?: number } | undefined;
      return `${cart?.item_count ?? 0} item(s), Rs ${cart?.total ?? 0}`;
    }
    case 'preview_order':
      return `confirmation ${String(r.confirmation_id).slice(0, 12)}..., Rs ${((r.cart as { total?: number })?.total ?? 0)}`;
    case 'place_order': {
      const order = r.order as { order_id?: string; total?: number } | undefined;
      return `order ${order?.order_id ?? '?'} placed, Rs ${order?.total ?? 0}`;
    }
    case 'track_order': {
      const order = r.order as { status?: string; minutes_remaining?: number } | undefined;
      return `${order?.status ?? '?'}, ~${order?.minutes_remaining ?? 0} min left`;
    }
    case 'cancel_order':
      return 'order cancelled';
    case 'get_profile': {
      const p = r.profile as { diet?: string; allergens?: string[] } | undefined;
      return `${p?.diet ?? '?'}${p?.allergens?.length ? `, allergic to ${p.allergens.join('/')}` : ''}`;
    }
    case 'list_orders':
      return `${r.count ?? 0} past order(s)`;
    default:
      return 'ok';
  }
}

// ---------------------------------------------------------------------------
// The loop
// ---------------------------------------------------------------------------

/**
 * A healthy turn is search -> add -> preview -> reply, which is four requests.
 *
 * This was 5 to ration Groq's 100-requests-a-day budget, and that economy cost correctness: on a
 * 40-intent run, four failures were turns that spent every step searching and had none left to
 * speak with, ending on the generic fallback line. A provider with headroom should not pay for
 * another provider's limits, so it is configurable -- 8 by default, and worth lowering to 5 on a
 * tight free tier, where a shorter leash is the lesser evil.
 */
const MAX_STEPS = env.agentMaxSteps;
const MODEL_DOWN = 'I could not reach the model just now. Please send that again.';
/** Calls that only make sense if something can be ordered. */
const ORDERING_TOOLS = new Set(['search_restaurants', 'search_dishes', 'add_to_cart', 'preview_order', 'place_order']);
/** Keep the last N conversation messages; older turns fall off the front. */
const HISTORY_LIMIT = 12;

export interface RunTurnOptions {
  userId: string;
  sessionId?: string | null;
  message: string;
  emit?: Emit;
  signal?: AbortSignal;
  /** Evals pass a fixed clock so time-of-day suggestions do not make runs irreproducible. */
  now?: Date;
}

export interface GenieTurnResult {
  sessionId: string;
  reply: string;
  events: GenieEvent[];
  analysis: MessageAnalysis;
  state: GenieState;
  toolCalls: { name: string; args: Record<string, unknown>; ok: boolean; code?: string }[];
  stats: {
    toolCalls: number;
    steps: number;
    latencyMs: number;
    inputTokens: number;
    outputTokens: number;
    costInr: number;
    model: string;
  };
}

export async function runGenieTurn(opts: RunTurnOptions): Promise<GenieTurnResult> {
  const started = Date.now();
  const events: GenieEvent[] = [];
  const emit: Emit = (e) => {
    events.push(e);
    opts.emit?.(e);
  };

  // ---- session ----
  const session = opts.sessionId
    ? await prisma.chatSession.findFirst({ where: { id: opts.sessionId, userId: opts.userId } })
    : null;
  const sessionRow =
    session ?? (await prisma.chatSession.create({ data: { userId: opts.userId } }));

  const history = parseJson<LlmMessage[]>(sessionRow.messages, []);
  const state: GenieState = { ...emptyState(), ...parseJson<Partial<GenieState>>(sessionRow.state, {}) };

  // ---- per-turn state reset ----
  state.previewsThisTurn = 0;
  state.cartTouchedThisTurn = false;
  state.cartChoicePending = false;
  /** Refusals already issued this turn, as "tool:CODE"; a repeat ends the turn. */
  const blockedThisTurn = new Set<string>();
  /** Dishes this turn's searches put in front of the model, so an offer can be recognised later. */
  const shownThisTurn: OfferedDish[] = [];

  const profile = await loadProfile(opts.userId);
  const ctx: ToolContext = { profile, source: 'genie' };

  /*
   * The cart as it stands. Read before the ask-or-act decision, and restated in the prompt, for
   * the same reason the pending preview is: the tool transcript is not replayed between turns, so
   * without this the model is told to act on "the current cart" while having no idea what is in it.
   */
  const cartNow = await callTool(ctx, 'view_cart', {});
  const cartView = cartNow.ok
    ? (cartNow.result as { cart?: { items?: { dish_id: string; name: string; qty: number; unit_price: number }[]; total?: number } }).cart
    : undefined;
  const cartHasItems = (cartView?.items?.length ?? 0) > 0;

  const analysis = analyzeMessage(opts.message, {
    /*
     * A cart is a referent whether or not this session remembers putting it there. The flag is
     * session state and the cart is the user's, so a diner who leaves a cart and comes back to a
     * new chat would otherwise be asked "two of what?" with the answer sitting in front of them.
     */
    hasReferent: state.hasReferent || cartHasItems,
    clarifyCount: state.clarifyCount,
    pendingConfirmationId: state.pendingConfirmationId,
  });
  // A yes only counts if there is a preview waiting for one.
  state.confirmedThisTurn =
    analysis.isAffirmation && Boolean(state.pendingConfirmationId) && state.previewShownInEarlierTurn;
  if (analysis.decision === 'ask') state.clarifyCount += 1;

  /*
   * A money ceiling the diner states sticks for the session, and only a lower one replaces it.
   * "under 350" in the first message still binds three turns later, when the cart has grown and
   * the original words have scrolled out of the context window.
   */
  if (analysis.constraints.maxTotal !== null) {
    state.statedBudget =
      state.statedBudget === null
        ? analysis.constraints.maxTotal
        : Math.min(state.statedBudget, analysis.constraints.maxTotal);
  }
  // A quantity, by contrast, applies to the request that named it and not to later turns.
  state.statedQty = analysis.constraints.qty ?? null;

  emit({
    type: 'turn_start',
    decision: analysis.decision,
    rationale: analysis.rationale,
    constraints: analysis.constraints,
  });

  const memory = await recallPreferences(opts.userId);

  let system = buildSystemPrompt({
    profile,
    analysis,
    memory,
    now: opts.now,
    pending:
      state.pendingConfirmationId && state.previewShownInEarlierTurn
        ? {
            confirmationId: state.pendingConfirmationId,
            total: state.pendingTotal,
            highValue: state.pendingHighValue,
          }
        : null,
    // Only when there is no preview waiting: a pending order outranks an older suggestion.
    offered: state.pendingConfirmationId ? null : state.offeredDish,
    cart:
      cartView?.items && cartView.items.length > 0
        ? { items: cartView.items, total: cartView.total ?? 0 }
        : null,
  });
  if (analysis.decision === 'ask') system += `\n\n# Clarification brief\n${clarificationBrief(analysis)}`;

  const messages: LlmMessage[] = [
    ...history.slice(-HISTORY_LIMIT),
    { role: 'user', content: opts.message },
  ];

  let provider: LlmProvider;
  try {
    provider = buildProvider();
  } catch (err) {
    const message = err instanceof LlmError ? err.message : 'No LLM provider configured.';
    emit({ type: 'error', message });
    throw err;
  }
  /*
   * The fallbacks, in order, each used at most once. A chain rather than a single provider because
   * a same-vendor sibling shares the primary's daily quota: when that is what ran out, only the
   * other vendor can help. `peekFallback` looks without consuming, so a branch can test whether a
   * switch is still possible before committing to one.
   */
  const fallbacks = buildFallbackChain();
  let fallbackIdx = 0;
  const peekFallback = () => (fallbackIdx < fallbacks.length ? fallbacks[fallbackIdx] : null);
  const takeFallback = () => (fallbackIdx < fallbacks.length ? fallbacks[fallbackIdx++] : null);

  const toolCalls: GenieTurnResult['toolCalls'] = [];
  let inputTokens = 0;
  let outputTokens = 0;
  let reply = '';
  /** The last successful preview of this turn, kept so the closing line can be built from it. */
  let lastPreview: PreviewShape | null = null;
  let steps = 0;
  /** Lines in the cart as of the last tool that reported it. An empty cart is owed no preview. */
  let cartLines = cartView?.items?.length ?? 0;
  let cartAfter: { dish_id: string }[] = cartView?.items ?? [];
  let malformedStreak = 0;
  let active = provider;

  for (let step = 0; step < MAX_STEPS; step++) {
    // The diner left this conversation: stop before spending or changing anything more.
    opts.signal?.throwIfAborted();
    steps = step + 1;

    const request = {
      system: step === MAX_STEPS - 1 ? `${system}\n\n${FINAL_TURN_NUDGE}` : system,
      messages,
      tools: TOOL_DEFS,
      // A clarifying turn gets no tools at all: the gate is the second lock, this is the first.
      disableTools: analysis.decision === 'ask' || step === MAX_STEPS - 1,
      temperature: 0.2,
    };

    let response;
    try {
      response = active.chatStream
        ? await active.chatStream(
            request,
            (delta) => emit({ type: 'text_delta', delta }),
            opts.signal,
          )
        : await active.chat(request, opts.signal);
    } catch (err) {
      if (err instanceof LlmError && err.retryable && peekFallback()) {
        const next = takeFallback()!;
        emit({ type: 'status', text: `${active.model} unavailable, retrying on ${next.model}.` });
        active = next;
        step -= 1;
        continue;
      }
      // The provider's own error text is for the log, not for the diner.
      console.error('[genie] model call failed', err instanceof Error ? err.message : err);
      emit({ type: 'error', message: MODEL_DOWN });
      throw err instanceof LlmError ? new LlmError(MODEL_DOWN, err.status, err.retryable) : err;
    }

    inputTokens += response.usage.inputTokens;
    outputTokens += response.usage.outputTokens;

    // A model writing tool calls as prose cannot drive this loop; move to one that can.
    if (response.toolCalls.length === 0 && TEXTUAL_TOOL_CALL.test(response.text)) {
      if (peekFallback()) {
        const next = takeFallback()!;
        emit({
          type: 'status',
          text: `${active.model} does not support tool calling here; switching to ${next.model}.`,
        });
        active = next;
        step -= 1;
        continue;
      }
      throw new LlmError(
        `${active.model} returned tool calls as text, so it cannot be used for ordering. Set GROQ_MODEL to a model with native tool calling (openai/gpt-oss-120b or openai/gpt-oss-20b).`,
        0,
        false,
      );
    }

    // Some providers emit prose alongside tool calls; keep the latest non-empty text as the reply.
    if (response.text.trim()) reply = response.text.trim();

    /*
     * M4 says the diner always sees a cart preview before being asked to agree. That is an
     * invariant, so it is enforced here rather than asked for in the prompt.
     *
     * Observed on sample intent 1: the agent searched, added a safe in-budget dish, went looking
     * for something spicier, found nothing, and then ended the turn describing a dish it had NOT
     * added at a total it had NOT committed to -- with no preview at all. The prose contradicted
     * the cart and there was nothing for the diner to say yes to.
     *
     * So a turn that changed the cart may not end without a preview. We synthesise the
     * preview_order call ourselves and let the loop continue, which puts the real total and ETA in
     * front of the model before it writes its closing line. The text written before the preview is
     * dropped, because it was composed without knowing what the order actually costs.
     */
    const owesPreview =
      response.toolCalls.length === 0 &&
      state.cartTouchedThisTurn &&
      cartLines > 0 &&
      state.previewsThisTurn === 0 &&
      analysis.decision !== 'ask';

    if (owesPreview) {
      emit({ type: 'status', text: 'Pricing the cart before asking you to confirm.' });
      reply = '';
      response = {
        ...response,
        text: '',
        toolCalls: [{ id: `forced_preview_${step}`, name: 'preview_order', args: {} }],
        finishReason: 'tool_calls',
      };
    } else if (response.toolCalls.length === 0) {
      break;
    }

    messages.push({
      role: 'assistant',
      content: response.text ?? '',
      toolCalls: response.toolCalls,
    });

    let refusedTwice = false;
    for (const call of response.toolCalls) {
      opts.signal?.throwIfAborted();
      // 1. Policy gate, before anything touches the database.
      const gate = gateToolCall(call.name, call.args, state, analysis);
      if (!gate.allow) {
        /*
         * A refusal the model will not take for an answer.
         *
         * The gate blocks cart changes on a turn that is asking a question, which is right, but
         * the model reads the error as something to retry and re-issues the same call. On the
         * bulk-order trap that produced nineteen tool calls against an average of four: four
         * blocked add_to_cart, four blocked preview_order, round and round. The gate's verdict
         * does not change within a turn, so the second identical refusal ends the turn.
         * Every call still gets its answer first: a history with an unanswered call is rejected
         * by the provider on the next request.
         */
        const refusal = `${call.name}:${gate.code}`;
        if (blockedThisTurn.has(refusal)) {
          emit({
            type: 'status',
            text: 'Genie policy: the same call was refused twice; ending the turn.',
          });
          refusedTwice = true;
        }
        blockedThisTurn.add(refusal);

        emit({ type: 'tool_call', id: call.id, name: call.name, args: call.args });
        emit({
          type: 'tool_result',
          id: call.id,
          name: call.name,
          ok: false,
          summary: gate.message ?? 'blocked by policy',
          code: gate.code,
          durationMs: 0,
        });
        toolCalls.push({ name: call.name, args: call.args, ok: false, code: gate.code });
        messages.push({
          role: 'tool',
          toolCallId: call.id,
          name: call.name,
          content: JSON.stringify({ error: { code: gate.code, message: gate.message } }),
        });
        continue;
      }

      // The gate may correct arguments the diner's own words settle; it never does so silently.
      let effectiveArgs = gate.patch ? { ...call.args, ...gate.patch } : call.args;

      /*
       * "cancel my order" names no id, and the agent has no tool that lists orders, so it gave up
       * and sent the diner to support. When their own words ask for it, it is the latest order.
       */
      if (call.name === 'cancel_order' && !effectiveArgs.order_id && ORDER_REQUEST.test(opts.message)) {
        const past = await callTool(ctx, 'list_orders', { limit: 1 });
        const latest = past.ok
          ? (past.result as { orders?: { order_id: string }[] }).orders?.[0]?.order_id
          : undefined;
        if (latest) effectiveArgs = { ...effectiveArgs, order_id: latest };
      }
      if (gate.patch) emit({ type: 'status', text: `Genie policy: ${gate.note ?? 'arguments corrected'}.` });

      emit({ type: 'tool_call', id: call.id, name: call.name, args: effectiveArgs });

      // 2. Execute through the shared core, which runs the server-side guardrails.
      const outcome = await callTool(ctx, call.name, effectiveArgs);

      if (!outcome.ok && outcome.error?.code === 'INVALID_INPUT') {
        malformedStreak += 1;
        if (malformedStreak >= 3 && peekFallback()) {
          const next = takeFallback()!;
          emit({
            type: 'status',
            text: `${active.model} keeps sending malformed arguments; switching to ${next.model}.`,
          });
          active = next;
          malformedStreak = 0;
        }
      } else {
        malformedStreak = 0;
      }

      applyToolOutcome(state, call.name, outcome.ok, outcome.result);
      // A confirmation the server rejected (expired, stale cart) must not block a new preview.
      if (call.name === 'place_order' && !outcome.ok) state.pendingConfirmationId = null;
      if (outcome.error?.code === 'CART_MIXED_RESTAURANT') {
        // The next "yes" answers the swap question, not an order previewed earlier.
        state.cartChoicePending = true;
        state.pendingConfirmationId = null;
        state.previewShownInEarlierTurn = false;
      }
      if (outcome.ok) {
        shownThisTurn.push(...dishesInResult(call.name, outcome.result));
        /*
         * Show the food. The trace proves a search happened and the prose explains the pick, but
         * neither shows a price, a rating or a veg mark -- and this is an ordering app.
         */
        const cards = dishCardsInResult(call.name, outcome.result);
        if (cards.length > 0) emit({ type: 'results', dishes: cards.slice(0, 8), query: call.args });
      }

      emit({
        type: 'tool_result',
        id: call.id,
        name: call.name,
        ok: outcome.ok,
        summary: summarise(call.name, outcome.ok, outcome.result, outcome.error?.message),
        code: outcome.error?.code,
        durationMs: outcome.durationMs,
      });
      toolCalls.push({
        name: call.name,
        args: effectiveArgs,
        ok: outcome.ok,
        code: outcome.error?.code,
      });

      // 3. Push state the UI cares about.
      const r = (outcome.result ?? {}) as Record<string, unknown>;
      if (outcome.ok) {
        const items = (r.cart as { items?: unknown[] } | undefined)?.items;
        if (items) {
          cartLines = items.length;
          cartAfter = items as { dish_id: string }[];
        }
        if (r.cart) emit({ type: 'cart', cart: r.cart });
        if (call.name === 'preview_order') {
          lastPreview = outcome.result as PreviewShape;
          emit({ type: 'preview', preview: outcome.result });
        }
        if (call.name === 'place_order' || call.name === 'track_order' || call.name === 'cancel_order') {
          emit({ type: 'order', order: r.order });
        }
      }

      messages.push({
        role: 'tool',
        toolCallId: call.id,
        name: call.name,
        content: JSON.stringify(
          outcome.ok ? compactForModel(call.name, outcome.result) : { error: outcome.error },
        ),
      });
    }
    if (refusedTwice) break;
  }

  /*
   * The preview invariant, enforced again after the loop.
   *
   * Inside the loop a forced preview is injected when the model stops calling tools. That misses
   * the case where the loop runs OUT of steps mid-flight: sample intent 1 added a dish on its last
   * step, so the turn ended with a cart, no preview and no reply -- exactly the thing M4 forbids,
   * reached by a path the in-loop check cannot see. The invariant is only an invariant if it holds
   * on every exit.
   */
  if (
    state.cartTouchedThisTurn &&
    cartLines > 0 &&
    state.previewsThisTurn === 0 &&
    analysis.decision !== 'ask'
  ) {
    emit({ type: 'status', text: 'Pricing the cart before asking you to confirm.' });
    const forced = await callTool(ctx, 'preview_order', {});
    emit({ type: 'tool_call', id: 'forced_preview_final', name: 'preview_order', args: {} });
    emit({
      type: 'tool_result',
      id: 'forced_preview_final',
      name: 'preview_order',
      ok: forced.ok,
      summary: forced.ok ? 'previewed' : (forced.error?.message ?? 'preview failed'),
      code: forced.error?.code,
      durationMs: 0,
    });
    toolCalls.push({ name: 'preview_order', args: {}, ok: forced.ok, code: forced.error?.code });
    applyToolOutcome(state, 'preview_order', forced.ok, forced.result);
    if (forced.ok) {
      lastPreview = forced.result as PreviewShape;
      emit({ type: 'preview', preview: forced.result });
      // Any reply written before the cart was priced describes a total nobody has computed.
      reply = '';
    }
  }

  if (!reply.trim()) {
    /*
     * A preview was taken this turn but the model never got a step to describe it -- most often
     * because the forced preview above landed on the last allowed step. The diner must still be
     * shown a total and asked for a yes, so the closing line is built from the preview itself.
     * Every number here came from preview_order, not from the model.
     */
    const data = lastPreview;

    if (data?.cart) {
      const items = (data.cart.items ?? [])
        .map((i) => (i.qty && i.qty > 1 ? `${i.qty} x ${i.name}` : i.name))
        .filter(Boolean)
        .join(', ');
      const where = data.cart.restaurant_name ? ` from ${data.cart.restaurant_name}` : '';
      const eta = data.eta_minutes ? `, arriving in about ${data.eta_minutes} minutes` : '';
      const ask = data.needs_extra_confirmation
        ? `That is above your usual budget. Confirm the Rs ${data.cart.total} and I will place it.`
        : 'Shall I place it?';
      reply = `In your cart: ${items}${where}. Total Rs ${data.cart.total}${eta}. ${ask}`;
    } else {
      /*
       * Nothing was built and nothing was said. "Let me know what you would like to order" reads
       * as if the diner had not spoken, which is worst precisely when they just answered a
       * question -- the trap run ended with Genie asking "shall I order ten of those?", the diner
       * saying yes, and Genie replying as though the conversation had not started. Say that the
       * attempt failed and invite the same answer again, so a retry is one short sentence away.
       */
      /*
       * Last chance to say something real. The model has searched, found whatever it found, and
       * run out of steps without speaking -- which is how "order 10 paneer biryanis" ended in a
       * blank stare: there is no paneer biryani in Pune at all, so every search came back empty
       * and the turn expired mid-hunt. One more call with no tools cannot loop, and the tool
       * results are still in `messages`, so it can report what it DID find and ask.
       */
      let spoke = false;
      try {
        const rescue = await active.chat(
          {
            system:
              `${system}\n\nYou have run out of steps for this turn. Tell the diner in one or two ` +
              `short sentences what you found or could not find, and ask them one question so they ` +
              `can keep going. Do not narrate your reasoning or mention tools or steps.`,
            messages,
            tools: [],
            disableTools: true,
            temperature: 0.2,
          },
          opts.signal,
        );
        if (rescue.text.trim()) {
          reply = rescue.text.trim();
          spoke = true;
        }
      } catch (err) {
        // A rescue that fails must not replace a bad reply with no reply at all.
        console.warn('[genie] rescue reply failed', err instanceof Error ? err.message : err);
      }

      if (!spoke) {
        reply = toolCalls.some((t) => !t.ok)
          ? 'I could not complete that. Could you tell me a bit more about what you would like?'
          : history.length > 1
            ? 'Sorry -- that did not go through on my side. Could you say that again?'
            : 'Let me know what you would like to order.';
      }
    }
  }
  /*
   * One gate for every path above: whatever produced `reply`, the diner must not be shown the
   * model's own deliberation. If that is all there was, fall back to a line that at least invites
   * them to continue.
   */
  const spoken = trimEchoedTail(stripReasoning(reply), opts.message);
  reply = spoken || 'Sorry -- I lost my thread there. Could you say that again?';

  // A change the reply reports but no tool made is corrected before the diner reads it.
  reply = correctUnbackedClaim(reply, toolCalls, cartView?.items ?? []) ?? reply;
  reply = noteRemovedDishes(reply, toolCalls, cartView?.items ?? [], cartAfter);

  // Outside serving hours the model blames the budget or the dish; say what is really wrong.
  const orderingCall = toolCalls.find((t) => ORDERING_TOOLS.has(t.name));
  if (orderingCall) {
    const city = typeof orderingCall.args.city === 'string' ? orderingCall.args.city : profile.city;
    if (city) {
      const inCity = await prisma.restaurant.findMany({
        where: { city },
        select: { openHours: true, isOpen: true },
      });
      // An unknown or misspelt city has no rows, which says nothing about opening hours.
      if (inCity.length > 0) reply = allClosedNotice(city, inCity, opts.now) ?? reply;
    }
  }

  emit({ type: 'message', text: reply });

  // A preview created this turn becomes "shown" now that the turn is over and the diner can read it.
  if (state.previewsThisTurn > 0) state.previewShownInEarlierTurn = true;

  /*
   * A turn that recommended a dish without adding it has still left a referent behind. Record it,
   * so "make it two" next turn is a quantity on a known dish rather than "two of what?", and so a
   * bare yes takes up the offer instead of building something the diner never saw.
   *
   * Only when the cart was untouched: once a dish is really in the cart, the cart is the referent.
   */
  if (!state.cartTouchedThisTurn && state.previewsThisTurn === 0) {
    const offer = offerInReply(reply, shownThisTurn);
    if (offer) {
      state.offeredDish = offer;
      state.hasReferent = true;
    }
  }

  /*
   * Record whether the reply the diner is about to read actually contains the pending total. This
   * is what gateToolCall checks before allowing a high-value order, so it is measured from the
   * final text, not from anything the model claims. Digits are compared with separators stripped
   * so "Rs 2,400" and "Rs 2400" both count.
   */
  if (state.pendingTotal !== null) {
    const digits = reply.replace(/[,\s\u00a0\u202f]/g, '');
    state.pendingTotalShown = digits.includes(String(Math.round(state.pendingTotal)));
  }
  state.confirmedThisTurn = false;

  // ---- persist ----
  const nextHistory: LlmMessage[] = [
    ...history,
    { role: 'user' as const, content: opts.message },
    { role: 'assistant' as const, content: reply },
  ].slice(-HISTORY_LIMIT);

  await prisma.chatSession.update({
    where: { id: sessionRow.id },
    data: { messages: JSON.stringify(nextHistory), state: JSON.stringify(state) },
  });

  const costInr =
    (inputTokens / 1_000_000) * active.pricing.inputPerMillion +
    (outputTokens / 1_000_000) * active.pricing.outputPerMillion;

  const stats = {
    toolCalls: toolCalls.length,
    steps,
    latencyMs: Date.now() - started,
    inputTokens,
    outputTokens,
    costInr: Math.round(costInr * 10000) / 10000,
    model: active.model,
  };
  emit({ type: 'done', stats: { ...stats, decision: analysis.decision } });

  return { sessionId: sessionRow.id, reply, events, analysis, state, toolCalls, stats };
}

export { env };
