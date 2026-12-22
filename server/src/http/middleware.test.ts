import { describe, expect, it } from 'vitest';
import { isLlmBudgetError } from './middleware.js';

/*
 * The strings below are verbatim from this project's own provider errors during real runs, not
 * invented. A spent free tier is the likeliest failure for anyone running this from the README,
 * and it should read as "come back tomorrow", not as a crash.
 */
describe('isLlmBudgetError', () => {
  it('recognises the Gemini daily free-tier message', () => {
    expect(
      isLlmBudgetError('gemini has no free-tier requests left today for gemini-3.1-flash-lite: {...}'),
    ).toBe(true);
  });

  it('recognises the Groq daily budget message', () => {
    expect(isLlmBudgetError('groq has no budget left today for openai/gpt-oss-120b: {')).toBe(true);
  });

  it('recognises a raw quota complaint from the provider body', () => {
    expect(isLlmBudgetError('429 RESOURCE_EXHAUSTED: generate_content_free_tier_requests quota')).toBe(
      true,
    );
  });

  it('does not mistake an outage or a transport failure for a spent budget', () => {
    expect(isLlmBudgetError('gemini-3.1-flash-lite unavailable (503)')).toBe(false);
    expect(isLlmBudgetError('fetch failed')).toBe(false);
    expect(isLlmBudgetError('UND_ERR_HEADERS_TIMEOUT')).toBe(false);
    expect(isLlmBudgetError('MALFORMED_FUNCTION_CALL')).toBe(false);
  });
});
