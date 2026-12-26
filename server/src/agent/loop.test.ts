/** Drives the real loop with a scripted model, to check what it sends back to the provider. */
import { describe, expect, it, vi } from 'vitest';
import type { LlmRequest, LlmResponse } from './providers/types.js';

const requests: LlmRequest['messages'][] = [];
let restaurants: { openHours: string; isOpen: boolean }[] = [];
let script: Partial<LlmResponse>[] = [];

vi.mock('../db.js', () => ({
  prisma: {
    restaurant: { findMany: async () => restaurants },
    chatSession: {
      findFirst: async () => null,
      create: async () => ({ id: 's1', messages: '[]', state: '{}' }),
      update: async () => ({}),
    },
  },
  parseJson: (v: string, fallback: unknown) => (v ? JSON.parse(v) : fallback),
  parseList: () => [],
}));
vi.mock('../auth/users.js', () => ({
  loadProfile: async () => ({ diet: 'veg', allergens: [], city: 'Bengaluru', budget_per_meal: 500 }),
}));
vi.mock('./memory.js', () => ({ recallPreferences: async () => [] }));
vi.mock('./prompt.js', () => ({ buildSystemPrompt: () => 'system', FINAL_TURN_NUDGE: '' }));
vi.mock('../tools/index.js', () => ({
  TOOLS: [],
  contextFor: () => ({}),
  callTool: async (_ctx: unknown, name: string) =>
    name === 'add_to_cart'
      ? { ok: false, error: { code: 'CART_MIXED_RESTAURANT', message: 'one restaurant' }, durationMs: 1 }
      : { ok: true, result: { cart: { items: [], total: 0 } }, durationMs: 1 },
}));
vi.mock('./providers/index.js', () => ({
  buildFallbackChain: () => [],
  buildProvider: () => ({
    model: 'scripted',
    pricing: { inputPerMillion: 0, outputPerMillion: 0 },
    chat: async (req: LlmRequest) => {
      requests.push(structuredClone(req.messages));
      return {
        text: 'Shall I swap your cart?',
        toolCalls: [],
        usage: { inputTokens: 0, outputTokens: 0 },
        finishReason: 'stop',
        ...script.shift(),
      };
    },
  }),
}));

const { runGenieTurn } = await import('./loop.js');

const call = (id: string, name: string) => ({ id, name, args: {} });

describe('runGenieTurn', () => {
  it('answers every tool call, even when a repeated refusal ends the turn', async () => {
    requests.length = 0;
    // place_order with nothing previewed is refused; asking twice more in one reply ends the turn.
    script = [
      { text: '', toolCalls: [call('a', 'place_order')] },
      { text: '', toolCalls: [call('b', 'place_order'), call('c', 'view_cart')] },
      { text: 'What would you like?' },
    ];
    await runGenieTurn({ userId: 'u1', message: 'order a pani puri' });
    const last = requests.at(-1)!;
    const asked = last.flatMap((m) => (m.role === 'assistant' ? (m.toolCalls ?? []) : [])).map((c) => c.id);
    const answered = last.flatMap((m) => (m.role === 'tool' ? [m.toolCallId] : []));
    expect(answered).toEqual(asked);
  });

  it('does not preview the old cart while asking whether to replace it', async () => {
    script = [
      { text: '', toolCalls: [call('a', 'add_to_cart')] },
      { text: '', toolCalls: [call('b', 'preview_order')] },
    ];
    const out = await runGenieTurn({ userId: 'u1', message: 'order a pani puri' });
    expect(out.events.some((e) => e.type === 'preview')).toBe(false);
    expect(out.toolCalls.at(-1)).toMatchObject({ name: 'preview_order', code: 'CART_CHOICE_PENDING' });
  });

  it('says restaurants are closed instead of blaming the budget', async () => {
    restaurants = [{ openHours: '10:00-23:00', isOpen: true }];
    script = [
      { text: '', toolCalls: [call('a', 'search_dishes')] },
      { text: 'Nothing under your budget. Raise it?' },
    ];
    // 08:00 IST
    const out = await runGenieTurn({ userId: 'u1', message: 'veg breakfast under 300', now: new Date('2026-12-26T02:30:00Z') });
    expect(out.reply).toContain('closed right now');
    expect(out.reply).toContain('10:00 IST');
    restaurants = [];
  });
});
