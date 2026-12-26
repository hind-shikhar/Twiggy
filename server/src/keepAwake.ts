/**
 * Render's free web service sleeps after 15 minutes without inbound traffic, and the next visitor
 * waits for it to boot. A request to our own public URL counts as inbound. This only keeps a
 * running service awake; it cannot wake a sleeping one.
 */
const EVERY_MS = 10 * 60_000;

export function startKeepAwake(publicUrl: string | undefined): NodeJS.Timeout | null {
  if (!publicUrl) return null; // not on Render: nothing to keep awake
  const url = `${publicUrl.replace(/\/+$/, '')}/api/health`;
  const timer = setInterval(() => {
    fetch(url, { signal: AbortSignal.timeout(30_000) }).catch((err: unknown) => {
      console.warn('[keep-awake] ping failed', err instanceof Error ? err.message : err);
    });
  }, EVERY_MS);
  timer.unref();
  return timer;
}
