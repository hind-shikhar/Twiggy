import { afterEach, describe, expect, it, vi } from 'vitest';
import { startKeepAwake } from './keepAwake.js';

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe('startKeepAwake', () => {
  it('pings the public health URL every ten minutes', async () => {
    vi.useFakeTimers();
    const fetched = vi.fn(async () => new Response('ok'));
    vi.stubGlobal('fetch', fetched);
    const timer = startKeepAwake('https://example.onrender.com/');
    await vi.advanceTimersByTimeAsync(20 * 60_000);
    expect(fetched).toHaveBeenCalledTimes(2);
    expect(fetched.mock.calls[0]).toContain('https://example.onrender.com/api/health');
    clearInterval(timer!);
  });

  it('does nothing without a public URL', () => {
    expect(startKeepAwake(undefined)).toBeNull();
  });
});
