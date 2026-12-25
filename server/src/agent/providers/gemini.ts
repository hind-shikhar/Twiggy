/**
 * Google Gemini generateContent. Tool results are `functionResponse` parts; the system prompt is
 * `systemInstruction`.
 */

import { coerceArgs, LlmError, type LlmProvider, type LlmRequest, type LlmResponse } from './types.js';

interface Part {
  text?: string;
  functionCall?: { name?: string; args?: Record<string, unknown> };
  functionResponse?: { name: string; response: Record<string, unknown> };
  /** Gemini 3 returns this on a functionCall part and requires it back on replay. */
  thoughtSignature?: string;
}

/**
 * Gemini's function declarations take a narrow OpenAPI 3 subset, not JSON Schema, and it rejects
 * the whole request rather than ignoring a keyword it does not know:
 *
 *   Unknown name "exclusiveMinimum" at 'tools[0].function_declarations[0]...': Cannot find field.
 *
 * So this is an allow-list, not a deny-list. A deny-list was what broke here: it covered `$schema`
 * and `additionalProperties` but not the numeric bounds that zod emits from `.positive()` and
 * `.min()`, and every request 400'd. An allow-list cannot be outgrown by the schema generator.
 *
 * The dropped keywords are only validation refinements -- our own zod schemas re-check every
 * argument server-side before a tool runs, so nothing is actually unenforced. The model simply is
 * not told about the bounds, and an out-of-range argument comes back as INVALID_INPUT.
 */
const GEMINI_SCHEMA_KEYS = new Set([
  'type',
  'format',
  'description',
  'nullable',
  'enum',
  'items',
  'properties',
  'required',
  'minItems',
  'maxItems',
  'anyOf',
]);

function cleanSchema(schema: unknown): unknown {
  if (Array.isArray(schema)) return schema.map(cleanSchema);
  if (schema && typeof schema === 'object') {
    const src = schema as Record<string, unknown>;
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(src)) {
      if (!GEMINI_SCHEMA_KEYS.has(k)) continue;
      // `properties` holds arbitrary field names, so recurse into its values, not its keys.
      if (k === 'properties' && v && typeof v === 'object') {
        const props: Record<string, unknown> = {};
        for (const [name, sub] of Object.entries(v as Record<string, unknown>)) {
          props[name] = cleanSchema(sub);
        }
        out[k] = props;
        continue;
      }
      out[k] = cleanSchema(v);
    }
    return out;
  }
  return schema;
}

/**
 * Patience is the only lever when the sibling model is out of quota.
 *
 * gemini-3.1-flash-lite answers 503 for roughly half of all calls, but it answers eventually, and
 * on a day when every other model's daily quota is spent, retrying the one with quota left beats
 * failing over to one with none. Six attempts with exponential backoff, capped at 20s.
 */
/** Past this, a "wait then retry" is a budget rather than a throttle, whatever it is called. */
const WAIT_IS_A_BUDGET_SECONDS = 120;

const MAX_UNAVAILABLE_RETRIES = 6;

/** A malformed tool call is the model's slip, not the request's; two re-rolls clear it. */
const MALFORMED_RETRIES = 2;

/** Long enough for a slow generation, short enough that a dead socket is still worth retrying. */
const REQUEST_TIMEOUT_MS = 75_000;

/** A socket that said nothing is worth two re-rolls before the turn is written off. */
const TRANSPORT_RETRIES = 2;

/** How long one model is worth waiting for. */
export interface Patience {
  unavailableRetries: number;
  transportRetries: number;
  timeoutMs: number;
  /** Longest single wait between retries; a longer stated delay goes to the next model. */
  maxWaitMs: number;
}

/** Nothing else to try: waiting is better than failing. */
export const PATIENT: Patience = {
  unavailableRetries: MAX_UNAVAILABLE_RETRIES,
  transportRetries: TRANSPORT_RETRIES,
  timeoutMs: REQUEST_TIMEOUT_MS,
  maxWaitMs: WAIT_IS_A_BUDGET_SECONDS * 1000 + 1000,
};

/** Another model is waiting: a diner should not sit through backoff while it does. */
export const IMPATIENT: Patience = {
  unavailableRetries: 1,
  transportRetries: 0,
  timeoutMs: 20_000,
  maxWaitMs: 5_000,
};

/**
 * A 429 from Gemini is two different things wearing one status code, exactly as on Groq:
 *
 *   - a per-minute throttle, which clears in seconds and should be waited out;
 *   - the free tier's per-day quota ("Quota exceeded for metric:
 *     generativelanguage.googleapis.com/generate_content_free_tier_requests, limit: 500"), which
 *     does not clear today and must not be waited on.
 *
 * This distinction was already made for Groq and then not carried over here, which cost a 40-intent
 * run its last 29 intents and 88 pointless retries -- about a minute of sleeping per intent for a
 * quota that was gone. The same bug, in the same shape, in the second provider.
 */
export function retryDelaySeconds(body: string): number | null {
  const m = /"retryDelay"\s*:\s*"(\d+(?:\.\d+)?)s"/.exec(body);
  return m ? Number(m[1]) : null;
}

/**
 * A spent daily budget, as opposed to a per-minute throttle wearing the same 429.
 *
 * `free_tier_requests` used to be in this test, and it is wrong: Gemini puts that string in the
 * per-MINUTE metric name too, so a throttle that clears in half a minute was being reported as
 * "no requests left today" and the provider failed over instead of waiting. The run that exposed
 * it is the proof -- intents 24 to 28 succeeded minutes after three intents were written off for a
 * spent daily quota, and a spent day does not un-spend itself.
 *
 * So: an explicit per-day marker, or the structural signal that works whatever the wording --
 * a wait measured in minutes is a budget, however the provider labels it.
 */
export function isDailyQuotaExhausted(body: string): boolean {
  if (/per\s?day|perday/i.test(body)) return true;
  const wait = retryDelaySeconds(body);
  return wait !== null && wait > WAIT_IS_A_BUDGET_SECONDS;
}

export class GeminiProvider implements LlmProvider {
  readonly id = 'gemini';
  readonly pricing: { inputPerMillion: number; outputPerMillion: number };

  constructor(
    private readonly apiKey: string,
    readonly model: string,
    /** Rupees per million tokens. Omitted for a model with no published price, which the eval
     *  then reports as unknown rather than as zero. */
    pricing?: { inputPerMillion: number; outputPerMillion: number },
    readonly patience: Patience = PATIENT,
  ) {
    this.pricing = pricing ?? { inputPerMillion: 0, outputPerMillion: 0 };
  }

  async chat(req: LlmRequest, signal?: AbortSignal, attempt = 0): Promise<LlmResponse> {
    const contents: { role: 'user' | 'model'; parts: Part[] }[] = [];

    /*
     * Calls Genie made on its own behalf rather than ones the model emitted -- the loop forces a
     * preview_order when a turn changed the cart without previewing. Gemini 3 demands a
     * thought_signature on every functionCall part it is shown, and a synthetic call has none, so
     * replaying it as a functionCall is a guaranteed 400. These are narrated as plain text
     * instead: the model still learns what happened and what came back, which is all it needs.
     */
    const narrated = new Set<string>();

    for (const m of req.messages) {
      if (m.role === 'user') {
        contents.push({ role: 'user', parts: [{ text: m.content }] });
      } else if (m.role === 'assistant') {
        const parts: Part[] = [];
        if (m.content) parts.push({ text: m.content });
        for (const c of m.toolCalls ?? []) {
          if (!c.signature) {
            narrated.add(c.id);
            parts.push({ text: `[Genie called ${c.name} with ${JSON.stringify(c.args)}]` });
            continue;
          }
          const part: Part = { functionCall: { name: c.name, args: c.args } };
          // Replaying a Gemini 3 function call without its signature is a hard 400.
          part.thoughtSignature = c.signature;
          parts.push(part);
        }
        if (parts.length > 0) contents.push({ role: 'model', parts });
      } else if (narrated.has(m.toolCallId)) {
        contents.push({ role: 'user', parts: [{ text: `[${m.name} returned ${m.content}]` }] });
      } else {
        let parsed: Record<string, unknown>;
        try {
          const v: unknown = JSON.parse(m.content);
          parsed = v && typeof v === 'object' ? (v as Record<string, unknown>) : { result: m.content };
        } catch {
          parsed = { result: m.content };
        }
        contents.push({
          role: 'user',
          parts: [{ functionResponse: { name: m.name, response: parsed } }],
        });
      }
    }

    const body: Record<string, unknown> = {
      contents,
      systemInstruction: { parts: [{ text: req.system }] },
      generationConfig: {
        temperature: req.temperature ?? 0.2,
        /*
         * Gemini 3 counts THINKING tokens against this ceiling, so a budget sized for the answer
         * alone can be spent entirely on deliberation and return an empty candidate with
         * finishReason MAX_TOKENS. The loop then sees a turn with no text and falls back to a
         * generic line. 4096 leaves room for both; thinking is capped below so most of it goes to
         * the reply.
         */
        maxOutputTokens: req.maxTokens ?? 4096,
        // Ordering needs sound tool choice, not deep reasoning. Mirrors reasoning_effort: 'low'.
        thinkingConfig: { thinkingBudget: 512 },
      },
    };
    if (!req.disableTools && req.tools.length > 0) {
      body.tools = [
        {
          functionDeclarations: req.tools.map((t) => ({
            name: t.name,
            description: t.description.slice(0, 1024),
            parameters: cleanSchema(t.parameters),
          })),
        },
      ];
    }

    const url = `https://generativelanguage.googleapis.com/v1beta/models/${this.model}:generateContent`;

    /*
     * A hung request must fail fast enough to be worth retrying.
     *
     * Gemini sometimes accepts the connection and then never sends headers. Node's undici waits
     * 300s before giving up, by which time the turn is lost: three harness errors across two eval
     * runs were this, each burning five minutes to produce nothing. A request that has said
     * nothing in REQUEST_TIMEOUT_MS is not going to, so abort it and re-roll instead.
     */
    let res: Response;
    try {
      res = await fetch(url, {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'x-goog-api-key': this.apiKey },
        body: JSON.stringify(body),
        signal: signal
          ? AbortSignal.any([signal, AbortSignal.timeout(this.patience.timeoutMs)])
          : AbortSignal.timeout(this.patience.timeoutMs),
      });
    } catch (err) {
      // The caller gave up: that is not ours to retry.
      if (signal?.aborted) throw new LlmError('Request aborted.', 0, false);
      if (attempt < this.patience.transportRetries) {
        console.warn(
          `[gemini] ${this.model} transport failure (${err instanceof Error ? err.name : 'unknown'}); retrying (attempt ${attempt + 1})`,
        );
        return this.chat(req, signal, attempt + 1);
      }
      throw new LlmError(
        `gemini transport failure after ${attempt + 1} attempts: ${err instanceof Error ? err.message : String(err)}`,
        0,
        true,
      );
    }

    if (!res.ok) {
      const text = await res.text().catch(() => '');

      /*
       * "This model is currently experiencing high demand. Spikes in demand are usually
       * temporary. Please try again later." -- Gemini says 503 UNAVAILABLE often enough on its
       * newer flash models that an unretried run is a coin toss. Two intents of a 40-intent run
       * died this way before this existed.
       *
       * Waiting is the right response and the API's own advice: the model is not gone, it is busy.
       * Failing over to another model is the second line of defence, not the first, because the
       * sibling model is usually busy for the same reason at the same moment.
       */
      if (res.status === 429 && isDailyQuotaExhausted(text)) {
        console.warn(
          `[gemini] daily free-tier quota spent for ${this.model}; needs another model: ${text.slice(0, 220)}`,
        );
        // retryable: true so the loop fails over -- another model has its own daily quota.
        throw new LlmError(
          `gemini has no free-tier requests left today for ${this.model}: ${text.slice(0, 300)}`,
          res.status,
          true,
        );
      }

      if ((res.status === 503 || res.status === 429) && attempt < this.patience.unavailableRetries) {
        /*
         * When the provider says how long to wait, believe it rather than guessing: a throttle
         * that states 28s is not cleared by backing off 4s and burning an attempt. Only for a
         * throttle, though -- a 503 overload has no stated delay and nothing to honour.
         */
        const stated = retryDelaySeconds(text);
        const ms =
          stated !== null && stated <= WAIT_IS_A_BUDGET_SECONDS
            ? stated * 1000 + Math.random() * 1000
            : Math.min(2 ** attempt * 4000 + Math.random() * 1000, 20_000);
        if (ms > this.patience.maxWaitMs) {
          throw new LlmError(`gemini asked for a ${Math.round(ms / 1000)}s wait on ${this.model}.`, res.status, true);
        }
        console.warn(
          `[gemini] ${this.model} ${res.status === 429 ? 'throttled' : 'unavailable'} (${res.status}); retrying in ${Math.round(ms / 1000)}s (attempt ${attempt + 1})`,
        );
        await new Promise((resolve) => setTimeout(resolve, ms));
        if (signal?.aborted) throw new LlmError('Request aborted while waiting on Gemini.', res.status, false);
        return this.chat(req, signal, attempt + 1);
      }

      throw new LlmError(
        `gemini returned ${res.status}: ${text.slice(0, 500)}`,
        res.status,
        res.status === 429 || res.status >= 500,
      );
    }

    const json = (await res.json()) as {
      candidates?: { content?: { parts?: Part[] }; finishReason?: string }[];
      usageMetadata?: {
        promptTokenCount?: number;
        candidatesTokenCount?: number;
        thoughtsTokenCount?: number;
      };
    };
    const candidate = json.candidates?.[0];
    const parts = candidate?.content?.parts ?? [];
    const text = parts.map((p) => p.text ?? '').join('');

    /*
     * An empty candidate is never nothing -- it always has a reason, and that reason is the only
     * thing that tells you whether to raise a token ceiling, loosen a filter or fix a prompt.
     * Four eval failures were diagnosed from the absence of this line.
     */
    if (!text && parts.every((p) => !p.functionCall)) {
      console.warn(
        `[gemini] ${this.model} returned no text and no tool call; finishReason=${candidate?.finishReason ?? 'none'}, ` +
          `output=${json.usageMetadata?.candidatesTokenCount ?? 0} tok, thoughts=${json.usageMetadata?.thoughtsTokenCount ?? 0} tok`,
      );

      /*
       * MALFORMED_FUNCTION_CALL means the model meant to call a tool and emitted invalid JSON for
       * it. Nothing is wrong with the request, so the same request usually succeeds on a second
       * try; returning the empty candidate instead strands the loop with no tool call and no
       * words, which surfaces to the diner as the generic "let me know what you would like" line.
       * That is what it looked like when the budget trap stalled mid-conversation.
       */
      if (candidate?.finishReason === 'MALFORMED_FUNCTION_CALL' && attempt < MALFORMED_RETRIES) {
        console.warn(`[gemini] retrying after a malformed function call (attempt ${attempt + 1})`);
        return this.chat(req, signal, attempt + 1);
      }

      /*
       * Re-rolls exhausted. Returning the empty candidate here is what strands the turn: the loop
       * gets no tool call and no words, and the diner reads "Let me know what you would like to
       * order" after having just been asked a question and answered it.
       *
       * One more attempt with the tools withheld cannot fail the same way, because there is no
       * function call left to malform. The model can still say something useful -- re-offer what
       * it had found, or ask again -- and a turn that ends in words the diner can act on beats a
       * turn that ends in a dead end. It cannot act unilaterally either: with no tools it can
       * neither add nor order anything, so the worst case is a wasted sentence.
       */
      if (candidate?.finishReason === 'MALFORMED_FUNCTION_CALL' && !req.disableTools) {
        console.warn(`[gemini] malformed function call persisted; answering in words instead`);
        /*
         * Withholding the tools is not enough on its own. A model that was mid-way through
         * deciding which tool to call, asked for prose instead, writes the deciding out loud --
         * the first run of this fallback replied to a hungry office with "Thinking Process: 1.
         * Analyse the user's input", which is worse than saying nothing. Name the audience.
         */
        return this.chat(
          {
            ...req,
            disableTools: true,
            system:
              `${req.system}\n\nAnswer the diner directly in one or two short sentences. Do not ` +
              `narrate your reasoning, number your steps, or mention tools: they are reading this ` +
              `in a chat window and want to know what happens next.`,
          },
          signal,
          attempt + 1,
        );
      }
    }

    return {
      text,
      toolCalls: parts
        .filter((p) => p.functionCall?.name)
        .map((p, i) => ({
          id: `call_${i}_${p.functionCall!.name}`,
          name: p.functionCall!.name!,
          args: coerceArgs(p.functionCall!.args),
          // Kept so the next request can hand it straight back; see LlmToolCall.signature.
          signature: p.thoughtSignature,
        })),
      usage: {
        inputTokens: json.usageMetadata?.promptTokenCount ?? 0,
        outputTokens: json.usageMetadata?.candidatesTokenCount ?? 0,
      },
      model: this.model,
      finishReason: parts.some((p) => p.functionCall) ? 'tool_calls' : (json.candidates?.[0]?.finishReason ?? 'stop'),
    };
  }
}

/** Exported for tests only: the schema cleaner is pure and worth pinning down. */
export const __testing = { cleanSchema };
