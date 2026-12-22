import { describe, expect, it } from 'vitest';
import { __testing } from './openaiCompatible.js';

const { isDailyBudgetExhausted, retryAfterSeconds } = __testing;

/*
 * These are verbatim 429 bodies from real runs. Three eval runs were lost to this one predicate
 * guessing wrong -- each time because a daily budget was mistaken for a burst and slept through
 * instead of failed over. The strings are the point of the test; keep them exact.
 */
const TPD_EXHAUSTED =
  '{"error":{"message":"Rate limit reached for model `openai/gpt-oss-120b` in organization `org_x` service tier `on_demand` on tokens per day (TPD): Limit 200000, Used 198653, Requested 2317. Please try again in 6m59.04s.","type":"tokens","code":"rate_limit_exceeded"}}';

const RPD_EXHAUSTED =
  '{"error":{"message":"Rate limit reached for model `openai/gpt-oss-20b` on requests per day (RPD): Limit 100, Used 100. Please try again in 23m0s.","code":"rate_limit_exceeded"}}';

const TPM_BURST =
  '{"error":{"message":"Rate limit reached for model `openai/gpt-oss-120b` on tokens per minute (TPM): Limit 8000, Used 7700, Requested 900. Please try again in 13.62s.","code":"rate_limit_exceeded"}}';

describe('isDailyBudgetExhausted', () => {
  it('catches a tokens-per-day ceiling, which an RPD-only pattern missed', () => {
    expect(isDailyBudgetExhausted(TPD_EXHAUSTED)).toBe(true);
  });

  it('catches a requests-per-day ceiling', () => {
    expect(isDailyBudgetExhausted(RPD_EXHAUSTED)).toBe(true);
  });

  it('leaves a per-minute burst to be waited out', () => {
    expect(isDailyBudgetExhausted(TPM_BURST)).toBe(false);
  });

  it('treats any wait measured in minutes as a budget, whatever the limit is called', () => {
    // A limit this code has never heard of: the structural test has to carry it.
    const unknown =
      '{"error":{"message":"Rate limit reached on some future limit: Limit 1. Please try again in 9m12s.","code":"rate_limit_exceeded"}}';
    expect(isDailyBudgetExhausted(unknown)).toBe(true);
  });

  it('does not call a short wait a budget', () => {
    const brief =
      '{"error":{"message":"Rate limit reached on a new limit. Please try again in 4.5s.","code":"rate_limit_exceeded"}}';
    expect(isDailyBudgetExhausted(brief)).toBe(false);
  });
});

describe('retryAfterSeconds', () => {
  it('reads the wait Groq names in the body', () => {
    expect(retryAfterSeconds(TPM_BURST, null)).toBeCloseTo(13.62, 2);
  });

  it('reads a minutes-and-seconds wait', () => {
    expect(retryAfterSeconds(TPD_EXHAUSTED, null)).toBeCloseTo(419.04, 1);
  });

  it('prefers an explicit Retry-After header', () => {
    expect(retryAfterSeconds('{}', '30')).toBe(30);
  });

  it('returns null when no wait is stated', () => {
    expect(retryAfterSeconds('{"error":{"message":"nope"}}', null)).toBeNull();
  });
});
