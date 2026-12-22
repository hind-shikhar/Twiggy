import type { NextFunction, Request, Response } from 'express';
import { extractBearer, verifyAccessToken } from '../auth/tokens.js';
import { prisma } from '../db.js';
import { ToolError } from '../domain/types.js';
import { LlmError } from '../agent/providers/types.js';

declare global {
  // eslint-disable-next-line @typescript-eslint/no-namespace
  namespace Express {
    interface Request {
      userId?: string;
    }
  }
}

/** Wraps an async handler so a rejected promise reaches the error middleware instead of hanging. */
export function wrap(
  fn: (req: Request, res: Response, next: NextFunction) => Promise<unknown>,
) {
  return (req: Request, res: Response, next: NextFunction) => {
    void fn(req, res, next).catch(next);
  };
}

export const requireAuth = wrap(async (req, res, next) => {
  const token = extractBearer(req.header('authorization'));
  if (!token) {
    res.status(401).json({ error: { code: 'UNAUTHENTICATED', message: 'Missing bearer token.' } });
    return;
  }
  const claims = verifyAccessToken(token);
  if (!claims) {
    res
      .status(401)
      .json({ error: { code: 'UNAUTHENTICATED', message: 'Token is invalid or expired.' } });
    return;
  }
  const user = await prisma.user.findUnique({ where: { id: claims.sub }, select: { id: true } });
  if (!user) {
    res.status(401).json({ error: { code: 'UNAUTHENTICATED', message: 'Account not found.' } });
    return;
  }
  req.userId = user.id;
  next();
});

/**
 * Whether a provider's complaint means "no budget left today" rather than "something broke".
 *
 * Kept separate so it can be tested against the wording providers actually use: this project has
 * already shipped four separate bugs from treating a per-day budget as a transient throttle, and
 * every one of them was a regex nobody had exercised.
 */
export function isLlmBudgetError(message: string): boolean {
  return /no (free-tier )?(requests|budget) left|quota/i.test(message);
}

/** Single place that turns a domain ToolError into an HTTP response. */
export function errorHandler(
  err: unknown,
  _req: Request,
  res: Response,
  _next: NextFunction,
) {
  if (err instanceof ToolError) {
    res.status(err.httpStatus).json({
      error: { code: err.code, message: err.message, details: err.details },
    });
    return;
  }
  /*
   * A spent LLM budget is not a bug in this server, and reporting it as one wastes whoever is
   * reading. It is the single likeliest failure for anyone running this on a free tier, so say
   * what happened and that retrying the same second will not help. 503 also tells an automated
   * client this is temporary, which 500 does not.
   */
  if (err instanceof LlmError) {
    const outOfBudget = isLlmBudgetError(err.message);
    res.status(outOfBudget ? 503 : 502).json({
      error: {
        code: outOfBudget ? 'LLM_BUDGET_EXHAUSTED' : 'LLM_UNAVAILABLE',
        message: outOfBudget
          ? 'The language model behind Genie has no budget left on its current key, so Genie cannot reply right now. The commerce API and the MCP tools are unaffected and still work.'
          : 'The language model behind Genie could not be reached. The commerce API and the MCP tools are unaffected.',
        details: { provider_message: err.message.slice(0, 300) },
      },
    });
    return;
  }

  console.error('[http]', err);
  res.status(500).json({
    error: { code: 'INTERNAL_ERROR', message: 'Something went wrong on our side.' },
  });
}

/**
 * Crude fixed-window limiter for the unauthenticated endpoints. Enough to stop a loop from
 * minting ten thousand eval users; not a substitute for a real gateway.
 */
export function rateLimit(maxPerMinute: number) {
  const hits = new Map<string, { count: number; resetAt: number }>();
  return (req: Request, res: Response, next: NextFunction) => {
    const key = req.ip ?? 'unknown';
    const now = Date.now();
    const entry = hits.get(key);
    if (!entry || entry.resetAt < now) {
      hits.set(key, { count: 1, resetAt: now + 60_000 });
      next();
      return;
    }
    entry.count += 1;
    if (entry.count > maxPerMinute) {
      res
        .status(429)
        .set('Retry-After', String(Math.ceil((entry.resetAt - now) / 1000)))
        .json({ error: { code: 'RATE_LIMITED', message: 'Too many requests. Try again shortly.' } });
      return;
    }
    next();
  };
}
