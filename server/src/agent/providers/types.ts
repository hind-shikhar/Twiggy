/**
 * A provider-neutral tool-calling interface.
 *
 * Genie runs on Groq by default, but the judges may have a different key, so the agent loop talks
 * to this interface and never to a vendor SDK. Adding a provider is one file; the loop, the
 * guardrails and the evals are untouched.
 */

export interface LlmToolDef {
  name: string;
  description: string;
  /** JSON Schema object, generated from the tool's zod input schema. */
  parameters: Record<string, unknown>;
}

export interface LlmToolCall {
  id: string;
  name: string;
  args: Record<string, unknown>;
  /**
   * Opaque provider state that must be echoed back verbatim when this call is replayed.
   *
   * Gemini 3 is why: it returns a `thoughtSignature` on each functionCall part and rejects the
   * next request outright if the signature is missing -- "Function call is missing a
   * thought_signature in functionCall parts". Nothing here reads it; it only has to survive the
   * round trip, so it is deliberately untyped and ignored by every other provider.
   */
  signature?: string;
}

export type LlmMessage =
  | { role: 'user'; content: string }
  | { role: 'assistant'; content: string; toolCalls?: LlmToolCall[] }
  | { role: 'tool'; toolCallId: string; name: string; content: string };

export interface LlmUsage {
  inputTokens: number;
  outputTokens: number;
}

export interface LlmResponse {
  text: string;
  toolCalls: LlmToolCall[];
  usage: LlmUsage;
  model: string;
  /** 'tool_calls' | 'stop' | 'length' | other provider-specific reason. */
  finishReason: string;
}

export interface LlmRequest {
  system: string;
  messages: LlmMessage[];
  tools: LlmToolDef[];
  temperature?: number;
  maxTokens?: number;
  /** Forces the model to answer in prose, used for the final summarising turn. */
  disableTools?: boolean;
}

export interface LlmProvider {
  readonly id: string;
  readonly model: string;
  /** Rupees per 1M tokens, for the eval cost column. 0 when the tier is free. */
  readonly pricing: { inputPerMillion: number; outputPerMillion: number };
  chat(req: LlmRequest, signal?: AbortSignal): Promise<LlmResponse>;
  /**
   * Token-by-token generation. Optional: the loop falls back to `chat` and emits the reply in one
   * piece for providers that do not implement it, so G1 streaming is real where it is available
   * rather than faked everywhere.
   */
  chatStream?(
    req: LlmRequest,
    onTextDelta: (delta: string) => void,
    signal?: AbortSignal,
  ): Promise<LlmResponse>;
}

export class LlmError extends Error {
  constructor(
    message: string,
    public readonly status?: number,
    public readonly retryable = false,
  ) {
    super(message);
    this.name = 'LlmError';
  }
}

/** Models sometimes hand back arguments as a JSON string, or as a string of a string. */
export function coerceArgs(raw: unknown): Record<string, unknown> {
  if (raw == null) return {};
  if (typeof raw === 'object' && !Array.isArray(raw)) return raw as Record<string, unknown>;
  if (typeof raw === 'string') {
    const trimmed = raw.trim();
    if (trimmed === '' || trimmed === 'null') return {};
    try {
      const parsed = JSON.parse(trimmed);
      return coerceArgs(parsed);
    } catch {
      return { __unparsed: trimmed };
    }
  }
  return {};
}
