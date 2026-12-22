/**
 * Anthropic Messages API. Different wire shape from Chat Completions: tool results are user-turn
 * content blocks rather than a `tool` role, and the system prompt is a top-level field.
 */

import { coerceArgs, LlmError, type LlmProvider, type LlmRequest, type LlmResponse } from './types.js';

type Block =
  | { type: 'text'; text: string }
  | { type: 'tool_use'; id: string; name: string; input: Record<string, unknown> }
  | { type: 'tool_result'; tool_use_id: string; content: string };

export class AnthropicProvider implements LlmProvider {
  readonly id = 'anthropic';
  readonly pricing: { inputPerMillion: number; outputPerMillion: number };

  constructor(
    private readonly apiKey: string,
    readonly model: string,
    pricing?: { inputPerMillion: number; outputPerMillion: number },
  ) {
    // Rupees per million tokens, at roughly Rs 88 to the dollar.
    this.pricing = pricing ?? { inputPerMillion: 264, outputPerMillion: 1320 };
  }

  async chat(req: LlmRequest, signal?: AbortSignal): Promise<LlmResponse> {
    const messages: { role: 'user' | 'assistant'; content: Block[] }[] = [];

    for (const m of req.messages) {
      if (m.role === 'user') {
        messages.push({ role: 'user', content: [{ type: 'text', text: m.content }] });
      } else if (m.role === 'assistant') {
        const blocks: Block[] = [];
        if (m.content) blocks.push({ type: 'text', text: m.content });
        for (const c of m.toolCalls ?? []) {
          blocks.push({ type: 'tool_use', id: c.id, name: c.name, input: c.args });
        }
        if (blocks.length > 0) messages.push({ role: 'assistant', content: blocks });
      } else {
        // Consecutive tool results belong in one user turn.
        const block: Block = { type: 'tool_result', tool_use_id: m.toolCallId, content: m.content };
        const last = messages[messages.length - 1];
        if (last?.role === 'user' && last.content.every((b) => b.type === 'tool_result')) {
          last.content.push(block);
        } else {
          messages.push({ role: 'user', content: [block] });
        }
      }
    }

    const body: Record<string, unknown> = {
      model: this.model,
      system: req.system,
      messages,
      max_tokens: req.maxTokens ?? 1400,
      temperature: req.temperature ?? 0.2,
    };
    if (!req.disableTools && req.tools.length > 0) {
      body.tools = req.tools.map((t) => ({
        name: t.name,
        description: t.description,
        input_schema: t.parameters,
      }));
    }

    const res = await fetch('https://api.anthropic.com/v1/messages', {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'x-api-key': this.apiKey,
        'anthropic-version': '2023-06-01',
      },
      body: JSON.stringify(body),
      signal,
    });

    if (!res.ok) {
      const text = await res.text().catch(() => '');
      throw new LlmError(
        `anthropic returned ${res.status}: ${text.slice(0, 500)}`,
        res.status,
        res.status === 429 || res.status >= 500,
      );
    }

    const json = (await res.json()) as {
      content?: Block[];
      stop_reason?: string;
      usage?: { input_tokens?: number; output_tokens?: number };
    };

    const text = (json.content ?? [])
      .filter((b): b is { type: 'text'; text: string } => b.type === 'text')
      .map((b) => b.text)
      .join('\n');

    return {
      text,
      toolCalls: (json.content ?? [])
        .filter((b): b is { type: 'tool_use'; id: string; name: string; input: Record<string, unknown> } => b.type === 'tool_use')
        .map((b) => ({ id: b.id, name: b.name, args: coerceArgs(b.input) })),
      usage: {
        inputTokens: json.usage?.input_tokens ?? 0,
        outputTokens: json.usage?.output_tokens ?? 0,
      },
      model: this.model,
      finishReason: json.stop_reason === 'tool_use' ? 'tool_calls' : (json.stop_reason ?? 'stop'),
    };
  }
}
