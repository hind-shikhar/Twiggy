import { describe, expect, it } from 'vitest';
import { isDailyQuotaExhausted, retryDelaySeconds } from './gemini.js';

/*
 * Bodies in the shape Gemini actually returns. The per-minute one is the case that mattered:
 * `generate_content_free_tier_requests` appears in BOTH the per-minute and per-day metric names,
 * so matching on it classified a half-minute throttle as a spent day and failed over instead of
 * waiting. Seven intents of a 40-intent run were written off that way.
 */
const perMinute = JSON.stringify({
  error: {
    code: 429,
    status: 'RESOURCE_EXHAUSTED',
    message:
      "Quota exceeded for quota metric 'generate_content_free_tier_requests' and limit 'GenerateRequestsPerMinutePerProjectPerModel-FreeTier'",
    details: [{ '@type': 'type.googleapis.com/google.rpc.RetryInfo', retryDelay: '28s' }],
  },
});

const perDay = JSON.stringify({
  error: {
    code: 429,
    status: 'RESOURCE_EXHAUSTED',
    message:
      "Quota exceeded for quota metric 'generate_content_free_tier_requests' and limit 'GenerateRequestsPerDayPerProjectPerModel-FreeTier'",
    details: [{ '@type': 'type.googleapis.com/google.rpc.RetryInfo', retryDelay: '3600s' }],
  },
});

describe('isDailyQuotaExhausted', () => {
  it('does not mistake a per-minute throttle for a spent day', () => {
    expect(isDailyQuotaExhausted(perMinute)).toBe(false);
  });

  it('recognises a per-day limit by its name', () => {
    expect(isDailyQuotaExhausted(perDay)).toBe(true);
  });

  it('recognises a budget from the length of the wait alone, whatever it is called', () => {
    const unlabelled = JSON.stringify({
      error: { code: 429, details: [{ retryDelay: '1800s' }] },
    });
    expect(isDailyQuotaExhausted(unlabelled)).toBe(true);
  });

  it('treats a short unlabelled wait as a throttle', () => {
    expect(isDailyQuotaExhausted(JSON.stringify({ error: { details: [{ retryDelay: '12s' }] } }))).toBe(
      false,
    );
  });

  it('does not call an overload a quota problem', () => {
    expect(isDailyQuotaExhausted('{"error":{"code":503,"message":"The model is overloaded."}}')).toBe(
      false,
    );
  });
});

describe('retryDelaySeconds', () => {
  it('reads the delay Gemini states', () => {
    expect(retryDelaySeconds(perMinute)).toBe(28);
    expect(retryDelaySeconds(perDay)).toBe(3600);
  });

  it('reads a fractional delay', () => {
    expect(retryDelaySeconds('{"retryDelay": "6.5s"}')).toBe(6.5);
  });

  it('returns null when none is stated', () => {
    expect(retryDelaySeconds('{"error":{"code":503}}')).toBe(null);
  });
});
