/**
 * The fallback chain.
 *
 * This exists because of a bug worth not repeating. `buildFallbackProvider` returned a single
 * provider by taking the first branch that matched, so whenever a same-vendor sibling was
 * configured -- which it always was -- the cross-vendor branch underneath was dead code. The only
 * fallback Twiggy had was therefore the one kind that cannot help: a model sharing the primary's
 * daily quota, certain to be exhausted at the same instant.
 *
 * It was found by running the agent, not by reading it: both Gemini models answered 429 and the
 * request failed with 503 while Groq sat there with 77 requests unspent. So the ordering assertions
 * below are not decoration -- they are the part that review missed.
 */

import { beforeEach, afterEach, describe, expect, it, vi } from 'vitest';

const ENV = { ...process.env };

async function chainFor(overrides: Record<string, string>) {
  vi.resetModules();
  process.env = { ...ENV, ...overrides };
  const { buildFallbackChain } = await import('./index.js');
  return buildFallbackChain().map((p) => p.model);
}

beforeEach(() => {
  vi.resetModules();
});

afterEach(() => {
  process.env = { ...ENV };
  vi.resetModules();
});

describe('what to try after the primary model', () => {
  it('tries the sibling first and then the other vendor', async () => {
    const models = await chainFor({
      LLM_PROVIDER: 'gemini',
      GEMINI_API_KEY: 'test-gemini',
      GEMINI_MODEL: 'gemini-3.1-flash-lite',
      GEMINI_FALLBACK_MODEL: 'gemini-3.5-flash-lite',
      GROQ_API_KEY: 'test-groq',
      GROQ_MODEL: 'openai/gpt-oss-120b',
    });
    expect(models).toEqual(['gemini-3.5-flash-lite', 'openai/gpt-oss-120b']);
  });

  /*
   * The regression itself. A configured sibling must not hide the other vendor, because the daily
   * quota that sent us here is shared with that sibling.
   */
  it('still reaches the other vendor when a sibling is configured', async () => {
    const models = await chainFor({
      LLM_PROVIDER: 'gemini',
      GEMINI_API_KEY: 'test-gemini',
      GEMINI_MODEL: 'gemini-3.1-flash-lite',
      GEMINI_FALLBACK_MODEL: 'gemini-3.5-flash-lite',
      GROQ_API_KEY: 'test-groq',
      GROQ_MODEL: 'openai/gpt-oss-120b',
    });
    expect(models.length).toBe(2);
    expect(models.some((m) => m.startsWith('openai/'))).toBe(true);
  });

  it('works the same way starting from Groq', async () => {
    const models = await chainFor({
      LLM_PROVIDER: 'groq',
      GROQ_API_KEY: 'test-groq',
      GROQ_MODEL: 'openai/gpt-oss-120b',
      GROQ_FALLBACK_MODEL: 'openai/gpt-oss-20b',
      GEMINI_API_KEY: 'test-gemini',
      GEMINI_MODEL: 'gemini-3.1-flash-lite',
    });
    expect(models).toEqual(['openai/gpt-oss-20b', 'gemini-3.1-flash-lite']);
  });

  it('never lists the primary model as its own fallback', async () => {
    const models = await chainFor({
      LLM_PROVIDER: 'gemini',
      GEMINI_API_KEY: 'test-gemini',
      GEMINI_MODEL: 'gemini-3.1-flash-lite',
      GEMINI_FALLBACK_MODEL: 'gemini-3.1-flash-lite',
      GROQ_API_KEY: 'test-groq',
      GROQ_MODEL: 'openai/gpt-oss-120b',
    });
    expect(models).toEqual(['openai/gpt-oss-120b']);
  });

  it('offers nothing when the other vendor has no key', async () => {
    const models = await chainFor({
      LLM_PROVIDER: 'gemini',
      GEMINI_API_KEY: 'test-gemini',
      GEMINI_MODEL: 'gemini-3.1-flash-lite',
      GEMINI_FALLBACK_MODEL: 'gemini-3.1-flash-lite',
      GROQ_API_KEY: '',
    });
    expect(models).toEqual([]);
  });

  it('gives every entry a distinct model, so a switch always changes something', async () => {
    const models = await chainFor({
      LLM_PROVIDER: 'gemini',
      GEMINI_API_KEY: 'test-gemini',
      GEMINI_MODEL: 'gemini-3.1-flash-lite',
      GEMINI_FALLBACK_MODEL: 'gemini-3.5-flash-lite',
      GROQ_API_KEY: 'test-groq',
      GROQ_MODEL: 'openai/gpt-oss-120b',
    });
    expect(new Set(models).size).toBe(models.length);
  });
});

describe('how long each model is waited for', () => {
  const gemini = {
    LLM_PROVIDER: 'gemini',
    GEMINI_API_KEY: 'test-gemini',
    GEMINI_MODEL: 'gemini-3.1-flash-lite',
    GEMINI_FALLBACK_MODEL: 'gemini-3.5-flash-lite',
  };

  async function retries(overrides: Record<string, string>) {
    vi.resetModules();
    process.env = { ...ENV, ...overrides };
    const { buildProvider, buildFallbackChain } = await import('./index.js');
    return [buildProvider(), ...buildFallbackChain()].map(
      (p) => (p as { patience?: { unavailableRetries: number } }).patience?.unavailableRetries,
    );
  }

  it('gives up quickly on every Gemini model when another vendor is behind it', async () => {
    expect(await retries({ ...gemini, GROQ_API_KEY: 'test-groq' })).toEqual([1, 1, undefined]);
  });

  it('stays patient with the last resort', async () => {
    expect(await retries({ ...gemini, GROQ_API_KEY: '' })).toEqual([1, 6]);
  });
});
