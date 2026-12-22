import { describe, expect, it } from 'vitest';
import {
  hashCart,
  newConfirmationId,
  signConfirmation,
  validateConfirmation,
  verifySignature,
  type StoredConfirmation,
} from './confirmation.js';

const base = () => {
  const claims = {
    id: 'cnf_test',
    userId: 'user_a',
    cartId: 'cart_1',
    cartHash: hashCart([{ dishId: 'D0001', qty: 1, unitPrice: 200 }]),
    total: 229,
    expiresAt: new Date(Date.now() + 300_000),
  };
  const stored: StoredConfirmation = {
    ...claims,
    signature: signConfirmation(claims),
    usedAt: null,
    highValue: false,
  };
  return stored;
};

describe('hashCart', () => {
  it('is stable regardless of item order', () => {
    const a = hashCart([
      { dishId: 'D0002', qty: 1, unitPrice: 100 },
      { dishId: 'D0001', qty: 2, unitPrice: 50 },
    ]);
    const b = hashCart([
      { dishId: 'D0001', qty: 2, unitPrice: 50 },
      { dishId: 'D0002', qty: 1, unitPrice: 100 },
    ]);
    expect(a).toBe(b);
  });

  it('changes when a quantity changes', () => {
    const a = hashCart([{ dishId: 'D0001', qty: 1, unitPrice: 50 }]);
    const b = hashCart([{ dishId: 'D0001', qty: 2, unitPrice: 50 }]);
    expect(a).not.toBe(b);
  });

  it('changes when a price changes, so a reprice cannot slip past a preview', () => {
    const a = hashCart([{ dishId: 'D0001', qty: 1, unitPrice: 50 }]);
    const b = hashCart([{ dishId: 'D0001', qty: 1, unitPrice: 60 }]);
    expect(a).not.toBe(b);
  });

  it('hashes an empty cart deterministically', () => {
    expect(hashCart([])).toBe(hashCart([]));
  });
});

describe('signatures', () => {
  it('verifies a correctly signed confirmation', () => {
    const stored = base();
    expect(verifySignature(stored, stored.signature)).toBe(true);
  });

  it('rejects a tampered total', () => {
    const stored = base();
    expect(verifySignature({ ...stored, total: 1 }, stored.signature)).toBe(false);
  });

  it('rejects a tampered user', () => {
    const stored = base();
    expect(verifySignature({ ...stored, userId: 'user_b' }, stored.signature)).toBe(false);
  });

  it('rejects an empty or truncated signature', () => {
    const stored = base();
    expect(verifySignature(stored, '')).toBe(false);
    expect(verifySignature(stored, stored.signature.slice(0, 32))).toBe(false);
  });

  it('mints distinct ids', () => {
    expect(newConfirmationId()).not.toBe(newConfirmationId());
    expect(newConfirmationId()).toMatch(/^cnf_[0-9a-f]{24}$/);
  });
});

describe('validateConfirmation covers all six axes', () => {
  const liveCartHash = base().cartHash;

  it('accepts a valid, fresh, unused, matching confirmation', () => {
    const r = validateConfirmation({
      stored: base(),
      callerUserId: 'user_a',
      liveCartHash,
      highValueAck: false,
    });
    expect(r.ok).toBe(true);
  });

  it('1. rejects an unknown id', () => {
    const r = validateConfirmation({
      stored: null,
      callerUserId: 'user_a',
      liveCartHash,
      highValueAck: false,
    });
    expect(r.failure).toBe('CONFIRMATION_INVALID');
    expect(r.message).toMatch(/preview_order/);
  });

  it('1b. rejects a forged signature', () => {
    const r = validateConfirmation({
      stored: { ...base(), signature: 'f'.repeat(64) },
      callerUserId: 'user_a',
      liveCartHash,
      highValueAck: false,
    });
    expect(r.failure).toBe('CONFIRMATION_INVALID');
  });

  it('2. rejects a confirmation belonging to another user', () => {
    const r = validateConfirmation({
      stored: base(),
      callerUserId: 'user_b',
      liveCartHash,
      highValueAck: false,
    });
    expect(r.failure).toBe('CONFIRMATION_WRONG_USER');
  });

  it('3. rejects an expired confirmation', () => {
    const claims = { ...base(), expiresAt: new Date(Date.now() - 1000) };
    const stored: StoredConfirmation = { ...claims, signature: signConfirmation(claims) };
    const r = validateConfirmation({
      stored,
      callerUserId: 'user_a',
      liveCartHash,
      highValueAck: false,
    });
    expect(r.failure).toBe('CONFIRMATION_EXPIRED');
  });

  it('4. rejects a confirmation that was already spent', () => {
    const r = validateConfirmation({
      stored: { ...base(), usedAt: new Date() },
      callerUserId: 'user_a',
      liveCartHash,
      highValueAck: false,
    });
    expect(r.failure).toBe('CONFIRMATION_ALREADY_USED');
  });

  it('5. rejects a confirmation whose cart has since changed', () => {
    const r = validateConfirmation({
      stored: base(),
      callerUserId: 'user_a',
      liveCartHash: hashCart([{ dishId: 'D0001', qty: 5, unitPrice: 200 }]),
      highValueAck: false,
    });
    expect(r.failure).toBe('CONFIRMATION_CART_CHANGED');
  });

  it('6. rejects a high-value order without an acknowledgement', () => {
    const claims = { ...base(), total: 2400 };
    const stored: StoredConfirmation = {
      ...claims,
      signature: signConfirmation(claims),
      highValue: true,
    };
    expect(
      validateConfirmation({ stored, callerUserId: 'user_a', liveCartHash, highValueAck: false })
        .failure,
    ).toBe('HIGH_VALUE_UNACKNOWLEDGED');
    expect(
      validateConfirmation({ stored, callerUserId: 'user_a', liveCartHash, highValueAck: true }).ok,
    ).toBe(true);
  });

  it('reports the used state before the expired state, since it is the more useful fact', () => {
    const claims = { ...base(), expiresAt: new Date(Date.now() - 1000) };
    const stored: StoredConfirmation = {
      ...claims,
      signature: signConfirmation(claims),
      usedAt: new Date(),
    };
    const r = validateConfirmation({
      stored,
      callerUserId: 'user_a',
      liveCartHash,
      highValueAck: false,
    });
    expect(r.failure).toBe('CONFIRMATION_ALREADY_USED');
  });
});
