/**
 * Chat Completions-shaped providers: Groq (our default), OpenRouter, Together, OpenAI itself and
 * any local vLLM. One implementation covers all of them because the tool-calling wire format is
 * identical.
 */

import { coerceArgs, LlmError, type LlmProvider, type LlmRequest, type LlmResponse } from './types.js';

interface ChatChoice {
  message?: {
    content?: string | null;
    /** gpt-oss models put chain-of-thought here; used only if `content` came back empty. */
    reasoning?: string | null;
    tool_calls?: { id?: string; function?: { name?: string; arguments?: string } }[] | null;
  };
  finish_reason?: string;
}

/**
 * Parses the wait Groq names in a 429 body: "Please try again in 13.62s", or "in 6m59.04s".
 *
 * The minutes form matters more than it looks. Reading only plain seconds returned null for every
 * long wait, which is exactly the case worth detecting -- so a seven-minute backoff was indistin-
 * guishable from no stated wait at all, and the caller fell back to its own short default.
 */
function retryAfterSeconds(body: string, header: string | null): number | null {
  const fromHeader = header ? Number(header) : NaN;
  if (Number.isFinite(fromHeader) && fromHeader > 0) return fromHeader;
  const withMinutes = /try again in (\d+)\s*m\s*([\d.]+)?\s*s?/i.exec(body);
  if (withMinutes) return Number(withMinutes[1]) * 60 + Number(withMinutes[2] ?? 0);
  const m = /try again in ([\d.]+)\s*s/i.exec(body);
  if (m) return Number(m[1]);
  return null;
}

/**
 * Not all 429s mean the same thing, and treating them alike wasted an eval run.
 *
 * A tokens-per-minute 429 clears in seconds: wait it out, because every model on the key shares
 * the same per-minute ceiling and switching models would hit it again immediately.
 *
 * A requests-per-day 429 does NOT clear in seconds -- the budget is gone until it resets hours
 * later. But that budget is **per model**, so the fallback model still has its own untouched
 * allowance. Here, failing over is the only thing that helps, and waiting is the one thing that
 * cannot. A 25-intent eval run died at intent 15 because this code waited 90 seconds per request
 * for a budget that was not coming back.
 */
/**
 * Is this 429 a budget that will not come back soon, rather than a burst to wait out?
 *
 * Naming the limits one at a time does not work. This matched "requests per day" and RPD, and then
 * a run died on "tokens per day (TPD): Limit 200000" -- the same mistake in a limit I had not
 * enumerated, for the third time in this codebase. So it also asks the structural question: the
 * provider states how long to wait, and a wait measured in minutes is a budget, whatever it is
 * called. Anything over WAIT_IS_A_BUDGET_SECONDS fails over to another provider instead of
 * sleeping through a quota that resets tomorrow.
 */
const WAIT_IS_A_BUDGET_SECONDS = 120;

function isDailyBudgetExhausted(body: string): boolean {
  if (/per day|\bRPD\b|\bTPD\b/i.test(body)) return true;
  const wait = retryAfterSeconds(body, null);
  return wait !== null && wait > WAIT_IS_A_BUDGET_SECONDS;
}

/** Groq names its own wait in the 429 body, so two patient retries clear a TPM burst. */
const MAX_RATE_LIMIT_RETRIES = 2;

export interface OpenAICompatibleOptions {
  id: string;
  baseUrl: string;
  apiKey: string;
  model: string;
  pricing?: { inputPerMillion: number; outputPerMillion: number };
  /** Extra headers, e.g. OpenRouter's attribution pair. */
  headers?: Record<string, string>;
}

export class OpenAICompatibleProvider implements LlmProvider {
  readonly id: string;
  readonly model: string;
  readonly pricing: { inputPerMillion: number; outputPerMillion: number };

  constructor(private readonly opts: OpenAICompatibleOptions) {
    this.id = opts.id;
    this.model = opts.model;
    this.pricing = opts.pricing ?? { inputPerMillion: 0, outputPerMillion: 0 };
  }

  /** Shared request body builder, so streaming and non-streaming cannot drift. */
  private buildBody(req: LlmRequest, stream: boolean): Record<string, unknown> {
    const messages: Record<string, unknown>[] = [{ role: 'system', content: req.system }];

    for (const m of req.messages) {
      if (m.role === 'user') {
        messages.push({ role: 'user', content: m.content });
      } else if (m.role === 'assistant') {
        const entry: Record<string, unknown> = { role: 'assistant', content: m.content || '' };
        if (m.toolCalls?.length) {
          entry.tool_calls = m.toolCalls.map((c) => ({
            id: c.id,
            type: 'function',
            function: { name: c.name, arguments: JSON.stringify(c.args) },
          }));
        }
        messages.push(entry);
      } else {
        messages.push({ role: 'tool', tool_call_id: m.toolCallId, name: m.name, content: m.content });
      }
    }

    const body: Record<string, unknown> = {
      model: this.opts.model,
      messages,
      temperature: req.temperature ?? 0.2,
      max_tokens: req.maxTokens ?? 1400,
    };
    if (!req.disableTools && req.tools.length > 0) {
      body.tools = req.tools.map((t) => ({
        type: 'function',
        function: { name: t.name, description: t.description, parameters: t.parameters },
      }));
      body.tool_choice = 'auto';
      /*
       * Allowed, because our executor runs a step's calls strictly in the order the model emitted
       * them and feeds every result back. That lets "add_to_cart then preview_order" happen in one
       * request instead of two, which on a 100-requests-per-window free tier is the difference
       * between evaluating 13 intents and evaluating 20.
       */
      body.parallel_tool_calls = true;
    }
    if (stream) {
      body.stream = true;
      body.stream_options = { include_usage: true };
    }

    /*
     * gpt-oss models reason before answering, and on a free tier that reasoning is most of the
     * token bill. 'low' keeps the tool-calling accuracy we need at a fraction of the output
     * tokens, and 'hidden' keeps the chain of thought out of the reply.
     */
    if (/gpt-oss/i.test(this.opts.model)) {
      body.reasoning_effort = 'low';
      body.reasoning_format = 'hidden';
    }

    return body;
  }

  /**
   * POSTs with backoff on 429.
   *
   * Groq's free tier allows 8,000 tokens a minute, which a multi-step agent turn can exhaust, and
   * the limit is per model -- so failing over to the fallback model does not help and spends one
   * of the day's requests. Waiting the interval the API itself names is both cheaper and more
   * honest.
   */
  private async post(
    body: Record<string, unknown>,
    signal?: AbortSignal,
    attempt = 0,
  ): Promise<Response> {
    const res = await fetch(`${this.opts.baseUrl.replace(/\/$/, '')}/chat/completions`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        authorization: `Bearer ${this.opts.apiKey}`,
        ...this.opts.headers,
      },
      body: JSON.stringify(body),
      signal,
    });

    if (res.ok) return res;

    const text = await res.text().catch(() => '');

    if (res.status === 429) {
      if (isDailyBudgetExhausted(text)) {
        console.warn(`[${this.id}] daily budget spent for ${this.opts.model}; needs another provider`);
        // retryable: true, so the loop fails over to the fallback model rather than giving up.
        throw new LlmError(
          `${this.id} has no budget left today for ${this.opts.model}: ${text.slice(0, 300)}`,
          res.status,
          true,
        );
      }

      if (attempt < MAX_RATE_LIMIT_RETRIES) {
        const wait = retryAfterSeconds(text, res.headers.get('retry-after')) ?? 2 ** attempt * 5;
        const ms = Math.min(wait * 1000 + 350, 45_000);
        console.warn(`[${this.id}] rate limited, waiting ${Math.round(ms / 1000)}s (attempt ${attempt + 1})`);
        await new Promise((resolve) => setTimeout(resolve, ms));
        if (signal?.aborted) throw new LlmError('Request aborted while rate limited.', 429, false);
        return this.post(body, signal, attempt + 1);
      }
    }

    throw new LlmError(
      `${this.id} returned ${res.status}: ${text.slice(0, 500)}`,
      res.status,
      res.status >= 500,
    );
  }

  async chat(req: LlmRequest, signal?: AbortSignal): Promise<LlmResponse> {
    const res = await this.post(this.buildBody(req, false), signal);

    const json = (await res.json()) as {
      choices?: ChatChoice[];
      usage?: { prompt_tokens?: number; completion_tokens?: number };
    };
    const choice = json.choices?.[0];

    return {
      // A reasoning model can answer entirely in its reasoning channel and leave content empty.
      text: choice?.message?.content || choice?.message?.reasoning || '',
      toolCalls: (choice?.message?.tool_calls ?? []).map((c, i) => ({
        id: c.id ?? `call_${i}`,
        name: c.function?.name ?? '',
        args: coerceArgs(c.function?.arguments),
      })),
      usage: {
        inputTokens: json.usage?.prompt_tokens ?? 0,
        outputTokens: json.usage?.completion_tokens ?? 0,
      },
      model: this.opts.model,
      finishReason: choice?.finish_reason ?? 'stop',
    };
  }

  /**
   * Server-sent-event streaming. Text arrives as deltas and is forwarded immediately; tool calls
   * arrive as fragments indexed by position and are reassembled before the loop sees them,
   * because a half-built JSON argument string is useless to a tool.
   */
  async chatStream(
    req: LlmRequest,
    onTextDelta: (delta: string) => void,
    signal?: AbortSignal,
  ): Promise<LlmResponse> {
    const res = await this.post(this.buildBody(req, true), signal);
    if (!res.body) throw new LlmError(`${this.id} returned an empty stream.`);

    const reader = res.body.getReader();
    const decoder = new TextDecoder();
    let buffer = '';
    let text = '';
    let reasoning = '';
    let finishReason = 'stop';
    const usage = { inputTokens: 0, outputTokens: 0 };
    const partials = new Map<number, { id: string; name: string; args: string }>();

    const handleChunk = (payload: string) => {
      if (payload === '[DONE]') return;
      let parsed: {
        choices?: {
          delta?: {
            content?: string | null;
            reasoning?: string | null;
            tool_calls?: { index?: number; id?: string; function?: { name?: string; arguments?: string } }[];
          };
          finish_reason?: string | null;
        }[];
        usage?: { prompt_tokens?: number; completion_tokens?: number };
      };
      try {
        parsed = JSON.parse(payload);
      } catch {
        return; // a keep-alive or a truncated frame; the next one will carry the data
      }

      if (parsed.usage) {
        usage.inputTokens = parsed.usage.prompt_tokens ?? usage.inputTokens;
        usage.outputTokens = parsed.usage.completion_tokens ?? usage.outputTokens;
      }

      const choice = parsed.choices?.[0];
      if (!choice) return;
      if (choice.finish_reason) finishReason = choice.finish_reason;

      const content = choice.delta?.content;
      if (content) {
        text += content;
        onTextDelta(content);
      } else if (choice.delta?.reasoning) {
        // Not streamed to the user: reasoning is only a fallback if no content ever arrives.
        reasoning += choice.delta.reasoning;
      }

      for (const tc of choice.delta?.tool_calls ?? []) {
        const index = tc.index ?? 0;
        const entry = partials.get(index) ?? { id: '', name: '', args: '' };
        if (tc.id) entry.id = tc.id;
        if (tc.function?.name) entry.name = tc.function.name;
        if (tc.function?.arguments) entry.args += tc.function.arguments;
        partials.set(index, entry);
      }
    };

    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });
      // SSE frames are separated by a blank line; a frame may span several network chunks.
      let boundary = buffer.indexOf('\n\n');
      while (boundary !== -1) {
        const frame = buffer.slice(0, boundary);
        buffer = buffer.slice(boundary + 2);
        for (const line of frame.split('\n')) {
          if (line.startsWith('data:')) handleChunk(line.slice(5).trim());
        }
        boundary = buffer.indexOf('\n\n');
      }
    }

    const toolCalls = [...partials.entries()]
      .sort((a, b) => a[0] - b[0])
      .filter(([, v]) => v.name)
      .map(([i, v]) => ({ id: v.id || `call_${i}`, name: v.name, args: coerceArgs(v.args) }));

    return {
      text: text || (toolCalls.length === 0 ? reasoning.trim() : ''),
      toolCalls,
      usage,
      model: this.opts.model,
      finishReason: toolCalls.length > 0 ? 'tool_calls' : finishReason,
    };
  }
}

/** Exposed for tests: these predicates decide whether a run fails over or sleeps. */
export const __testing = { isDailyBudgetExhausted, retryAfterSeconds };
