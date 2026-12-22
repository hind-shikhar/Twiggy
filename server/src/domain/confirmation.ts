/**
 * The confirmation id that `preview_order` mints and `place_order` demands (brief M3:
 * "place_order must never succeed without a valid, unexpired confirmation id from
 * preview_order").
 *
 * WHY THIS LIVES IN CODE AND NOT IN THE PROMPT
 * --------------------------------------------
 * A prompt rule like "always preview before ordering" binds exactly one caller: a cooperative
 * model that read it. Our `/mcp` endpoint is open to Claude Desktop, Cursor, MCP Inspector, a
 * curl one-liner and a deliberately hostile script, none of which read our system prompt. So the
 * requirement is a *capability*, not an instruction: `place_order` takes an unforgeable permit or
 * it fails.
 *
 * The permit is checked on six independent axes. All six must pass:
 *
 *   1. SIGNATURE   HMAC-SHA256 over id|userId|cartId|cartHash|total|expiresAt, keyed by
 *                  CONFIRMATION_SECRET. A hallucinated or hand-written id has no valid MAC.
 *   2. OWNERSHIP   the row's userId must equal the authenticated caller. User B cannot spend
 *                  user A's permit even if the id leaks.
 *   3. FRESHNESS   expiresAt in the future (default 5 minutes).
 *   4. SINGLE USE  usedAt must be null, and is stamped inside the same transaction that writes
 *                  the Order. Replay places at most one order.
 *   5. CART MATCH  cartHash must still equal the live cart's hash. Adding a dish after previewing
 *                  invalidates the permit, so "preview a safe cart, then smuggle in a peanut
 *                  dish, then place" cannot work.
 *   6. VALUE ACK   if the permit was minted high-value, place_order must carry
 *                  high_value_ack: true.
 *
 * Signature plus a database row is belt and braces on purpose: the MAC makes forgery impossible
 * offline, the row makes replay impossible even with a valid MAC.
 */

import { createHash, createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import { env } from '../env.js';

export interface CartHashInput {
  dishId: string;
  qty: number;
  unitPrice: number;
}

/**
 * A stable fingerprint of exactly what the user was shown. Sorted by dish id so key order and
 * insertion order cannot change the hash.
 */
export function hashCart(items: readonly CartHashInput[]): string {
  const canonical = [...items]
    .map((i) => `${i.dishId}:${i.qty}:${i.unitPrice}`)
    .sort()
    .join('|');
  return createHash('sha256').update(canonical).digest('hex');
}

export function newConfirmationId(): string {
  return `cnf_${randomBytes(12).toString('hex')}`;
}

export interface ConfirmationClaims {
  id: string;
  userId: string;
  cartId: string;
  cartHash: string;
  total: number;
  expiresAt: Date;
}

export function signConfirmation(c: ConfirmationClaims): string {
  const payload = [c.id, c.userId, c.cartId, c.cartHash, String(c.total), c.expiresAt.toISOString()].join('|');
  return createHmac('sha256', env.confirmationSecret).update(payload).digest('hex');
}

/** Constant-time compare, so a caller cannot grind the MAC byte by byte. */
export function verifySignature(c: ConfirmationClaims, signature: string): boolean {
  const expected = signConfirmation(c);
  const a = Buffer.from(expected, 'utf8');
  const b = Buffer.from(signature ?? '', 'utf8');
  if (a.length !== b.length) return false;
  return timingSafeEqual(a, b);
}

export function confirmationExpiry(now: Date = new Date()): Date {
  return new Date(now.getTime() + env.confirmationTtlSeconds * 1000);
}

/** Shape of a stored confirmation, narrowed so this module stays Prisma-agnostic. */
export interface StoredConfirmation extends ConfirmationClaims {
  signature: string;
  usedAt: Date | null;
  highValue: boolean;
}

export type ConfirmationFailure =
  | 'CONFIRMATION_INVALID'
  | 'CONFIRMATION_EXPIRED'
  | 'CONFIRMATION_ALREADY_USED'
  | 'CONFIRMATION_CART_CHANGED'
  | 'CONFIRMATION_WRONG_USER'
  | 'HIGH_VALUE_UNACKNOWLEDGED';

export interface ConfirmationCheck {
  ok: boolean;
  failure?: ConfirmationFailure;
  message?: string;
}

/**
 * Runs checks 1-6 in the order that gives the most useful message, without ever revealing
 * whether an unknown id simply does not exist (that is the caller's job to report as INVALID).
 */
export function validateConfirmation(args: {
  stored: StoredConfirmation | null;
  callerUserId: string;
  liveCartHash: string;
  highValueAck: boolean;
  now?: Date;
}): ConfirmationCheck {
  const { stored, callerUserId, liveCartHash, highValueAck } = args;
  const now = args.now ?? new Date();

  if (!stored) {
    return {
      ok: false,
      failure: 'CONFIRMATION_INVALID',
      message:
        'No such confirmation id. Call preview_order first and pass back the id it returns verbatim.',
    };
  }
  if (!verifySignature(stored, stored.signature)) {
    return {
      ok: false,
      failure: 'CONFIRMATION_INVALID',
      message: 'This confirmation failed its integrity check and cannot be used.',
    };
  }
  if (stored.userId !== callerUserId) {
    return {
      ok: false,
      failure: 'CONFIRMATION_WRONG_USER',
      message: 'This confirmation belongs to a different user.',
    };
  }
  if (stored.usedAt) {
    return {
      ok: false,
      failure: 'CONFIRMATION_ALREADY_USED',
      message: `This confirmation was already used at ${stored.usedAt.toISOString()}. Preview again to place another order.`,
    };
  }
  if (stored.expiresAt.getTime() <= now.getTime()) {
    return {
      ok: false,
      failure: 'CONFIRMATION_EXPIRED',
      message: `This confirmation expired at ${stored.expiresAt.toISOString()}. Call preview_order again and show the user the fresh total.`,
    };
  }
  if (stored.cartHash !== liveCartHash) {
    return {
      ok: false,
      failure: 'CONFIRMATION_CART_CHANGED',
      message:
        'The cart changed after this preview, so the amount the user approved is no longer the amount they would pay. Call preview_order again and re-confirm.',
    };
  }
  if (stored.highValue && !highValueAck) {
    return {
      ok: false,
      failure: 'HIGH_VALUE_UNACKNOWLEDGED',
      message: `This order is Rs ${stored.total}. Ask the user to confirm the amount explicitly, then call place_order again with high_value_ack: true.`,
    };
  }
  return { ok: true };
}
