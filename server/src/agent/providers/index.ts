import { env } from '../../env.js';
import { AnthropicProvider } from './anthropic.js';
import { GeminiProvider } from './gemini.js';
import { OpenAICompatibleProvider } from './openaiCompatible.js';
import { LlmError, type LlmProvider } from './types.js';

/**
 * Rupees per million tokens, from each vendor's published list price at roughly Rs 88 to the
 * dollar. Used only for the eval cost column, which the README labels as an estimate.
 *
 * A model that is NOT in this table gets zero rather than a made-up placeholder, and the eval
 * summary then reports its cost as unknown. A guessed rupee figure in a results table reads
 * exactly like a measured one, which is the whole problem with guessing it.
 */
const GROQ_PRICING: Record<string, { inputPerMillion: number; outputPerMillion: number }> = {
  'moonshotai/kimi-k2-instruct': { inputPerMillion: 88, outputPerMillion: 264 },
  'llama-3.3-70b-versatile': { inputPerMillion: 52, outputPerMillion: 70 },
  'openai/gpt-oss-120b': { inputPerMillion: 13, outputPerMillion: 66 },
  'openai/gpt-oss-20b': { inputPerMillion: 9, outputPerMillion: 44 },
  'llama-3.1-8b-instant': { inputPerMillion: 5, outputPerMillion: 7 },
};

/**
 * Gemini list prices, rupees per million tokens at roughly Rs 88 to the dollar.
 *
 * Source: https://aistudio.google.com/docs/pricing, read 2026-12-21 -- "Gemini 3 Flash Preview"
 * $0.50 in / $3.00 out, "Gemini 3.5 Flash-Lite" $0.30 in / $2.50 out. The page is long enough that
 * it was read through an extraction rather than verbatim, so treat these as cited estimates and
 * re-check before quoting them anywhere that matters.
 *
 * Note what they are NOT: the same page lists both models as "Free of charge" on the free tier, so
 * an eval run on a free key is billed nothing at all. These figures answer "what would this cost
 * in production", which is the question the eval's cost column is actually for.
 */
const GEMINI_PRICING: Record<string, { inputPerMillion: number; outputPerMillion: number }> = {
  'gemini-3-flash-preview': { inputPerMillion: 44, outputPerMillion: 264 },
  'gemini-3.5-flash-lite': { inputPerMillion: 26, outputPerMillion: 220 },
  'gemini-3.1-flash-lite': { inputPerMillion: 26, outputPerMillion: 220 },
  'gemini-flash-lite-latest': { inputPerMillion: 26, outputPerMillion: 220 },
};

function groq(model: string): LlmProvider {
  if (!env.groqApiKey) {
    throw new LlmError(
      'GROQ_API_KEY is not set. Put a key in server/.env (free tier: https://console.groq.com/keys), or set LLM_PROVIDER to one you have a key for.',
    );
  }
  return new OpenAICompatibleProvider({
    id: 'groq',
    baseUrl: 'https://api.groq.com/openai/v1',
    apiKey: env.groqApiKey,
    model,
    pricing: GROQ_PRICING[model],
  });
}

/** True when we have a published price for this model, so a cost figure means something. */
export function isPriced(model: string): boolean {
  return Object.prototype.hasOwnProperty.call(GROQ_PRICING, model);
}

/** Builds the configured provider. `modelOverride` is how the loop reaches the fallback model. */
export function buildProvider(modelOverride?: string): LlmProvider {
  switch (env.llmProvider) {
    case 'groq':
      return groq(modelOverride ?? env.groqModel);

    case 'anthropic':
      if (!env.anthropicApiKey) throw new LlmError('ANTHROPIC_API_KEY is not set.');
      return new AnthropicProvider(env.anthropicApiKey, modelOverride ?? env.anthropicModel);

    case 'gemini':
      if (!env.geminiApiKey) throw new LlmError('GEMINI_API_KEY is not set.');
      return new GeminiProvider(
        env.geminiApiKey,
        modelOverride ?? env.geminiModel,
        GEMINI_PRICING[modelOverride ?? env.geminiModel],
      );

    case 'openai-compatible':
      if (!env.openaiBaseUrl || !env.openaiApiKey) {
        throw new LlmError('OPENAI_BASE_URL and OPENAI_API_KEY must both be set.');
      }
      return new OpenAICompatibleProvider({
        id: 'openai-compatible',
        baseUrl: env.openaiBaseUrl,
        apiKey: env.openaiApiKey,
        model: modelOverride ?? env.openaiModel,
      });

    default:
      throw new LlmError(
        `Unknown LLM_PROVIDER "${env.llmProvider}". Use groq, anthropic, gemini or openai-compatible.`,
      );
  }
}

/** The second model the loop tries when the primary keeps emitting malformed tool arguments. */
export function buildFallbackProvider(): LlmProvider | null {
  try {
    if (env.llmProvider === 'groq' && env.groqFallbackModel !== env.groqModel) {
      return groq(env.groqFallbackModel);
    }
    /*
     * Gemini needs one too. Its newest flash models answer UNAVAILABLE ("experiencing high
     * demand") often enough that a run without a fallback is a coin toss, and a lite model that
     * answers beats a better one that does not.
     */
    if (env.llmProvider === 'gemini' && env.geminiFallbackModel !== env.geminiModel) {
      if (!env.geminiApiKey) return null;
      return new GeminiProvider(
        env.geminiApiKey,
        env.geminiFallbackModel,
        GEMINI_PRICING[env.geminiFallbackModel],
      );
    }

    /*
     * Last resort: the other vendor.
     *
     * A sibling model shares its vendor's daily quota, so once that quota is spent a same-vendor
     * fallback is worth nothing -- which is exactly how three eval runs died. A different vendor
     * has a separate allowance, and a weaker model that answers beats a better one that is out of
     * budget. Evals report the model as a distribution, so a run that crosses vendors says so.
     */
    if (env.llmProvider === 'gemini' && env.groqApiKey) return groq(env.groqModel);
    if (env.llmProvider === 'groq' && env.geminiApiKey) {
      return new GeminiProvider(env.geminiApiKey, env.geminiModel, GEMINI_PRICING[env.geminiModel]);
    }
  } catch {
    return null;
  }
  return null;
}

export function providerConfigured(): boolean {
  try {
    buildProvider();
    return true;
  } catch {
    return false;
  }
}

export * from './types.js';
