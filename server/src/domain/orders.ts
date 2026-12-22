/**
 * Order lifecycle and the status simulator (brief M2).
 *
 *   PLACED -> ACCEPTED -> PREPARING -> OUT_FOR_DELIVERY -> DELIVERED
 *
 * The schedule is computed once, at placement, and stored on the row. Current status is then a
 * *pure function* of (schedule, now). That has two consequences worth stating:
 *
 *   - a server restart cannot corrupt an order's progress, because nothing is incremental;
 *   - the simulator is unit-testable by passing a fake `now`, with no timers in the test.
 *
 * A 2-second ticker exists only to persist transitions and push them over SSE. If it dies, reads
 * are still correct.
 */

import { randomBytes } from 'node:crypto';
import { prisma, parseJson } from '../db.js';
import { env } from '../env.js';
import { closedReason, isOpenNow } from './geo.js';
import { bus } from './events.js';
import {
  hashCart,
  validateConfirmation,
  type StoredConfirmation,
} from './confirmation.js';
import { revalidateCart, viewCart, type CartItemView } from './cart.js';
import { CANCELLABLE_STATUSES, ToolError, type OrderStatus } from './types.js';
import type { ResolvedProfile } from '../auth/users.js';

export interface OrderSchedule {
  /** ISO timestamps, wall clock, already scaled by ORDER_SPEED. */
  PLACED: string;
  ACCEPTED: string;
  PREPARING: string;
  OUT_FOR_DELIVERY: string;
  DELIVERED: string;
}

const PROGRESSION: OrderStatus[] = [
  'PLACED',
  'ACCEPTED',
  'PREPARING',
  'OUT_FOR_DELIVERY',
  'DELIVERED',
];

/**
 * Milestones as a fraction of the quoted ETA. The kitchen owns the first ~70%, the rider the
 * rest, which matches how a real delivery feels.
 */
function buildSchedule(etaMinutes: number, placedAt: Date): OrderSchedule {
  const speed = Math.max(env.orderSpeed, 1);
  const at = (fractionOfEta: number) =>
    new Date(placedAt.getTime() + (etaMinutes * fractionOfEta * 60_000) / speed).toISOString();
  return {
    PLACED: placedAt.toISOString(),
    ACCEPTED: at(0.08),
    PREPARING: at(0.2),
    OUT_FOR_DELIVERY: at(0.7),
    DELIVERED: at(1),
  };
}

/** The status an order is in at `now`, from its stored schedule. Never guesses. */
export function statusAt(
  order: { status: string; scheduleJson: string; cancelledAt: Date | null },
  now: Date = new Date(),
): OrderStatus {
  if (order.status === 'CANCELLED' || order.cancelledAt) return 'CANCELLED';
  const schedule = parseJson<OrderSchedule | null>(order.scheduleJson, null);
  if (!schedule) return order.status as OrderStatus;
  let current: OrderStatus = 'PLACED';
  for (const s of PROGRESSION) {
    const ts = schedule[s as keyof OrderSchedule];
    if (ts && new Date(ts).getTime() <= now.getTime()) current = s;
  }
  return current;
}

export function minutesRemaining(
  order: { scheduleJson: string },
  now: Date = new Date(),
): number {
  const schedule = parseJson<OrderSchedule | null>(order.scheduleJson, null);
  if (!schedule) return 0;
  const diffMs = new Date(schedule.DELIVERED).getTime() - now.getTime();
  // Report the *felt* wait: unscale so the user hears "22 minutes", not "22 seconds".
  return Math.max(0, Math.round((diffMs * Math.max(env.orderSpeed, 1)) / 60_000));
}

const STATUS_NOTES: Record<OrderStatus, string> = {
  PLACED: 'Order placed. Waiting for the restaurant to accept.',
  ACCEPTED: 'Restaurant accepted your order.',
  PREPARING: 'Your food is being prepared.',
  OUT_FOR_DELIVERY: 'Picked up. Your rider is on the way.',
  DELIVERED: 'Delivered. Enjoy!',
  CANCELLED: 'Order cancelled.',
};

export function statusNote(s: OrderStatus): string {
  return STATUS_NOTES[s];
}

// ---------------------------------------------------------------------------
// place_order
// ---------------------------------------------------------------------------

export interface PlaceOrderArgs {
  confirmationId: string;
  highValueAck?: boolean;
}

export async function placeOrder(profile: ResolvedProfile, args: PlaceOrderArgs) {
  const confirmationId = String(args.confirmationId ?? '').trim();
  if (!confirmationId) {
    throw new ToolError(
      'CONFIRMATION_INVALID',
      'place_order requires the confirmation_id returned by preview_order. Call preview_order, show the user the total, get an explicit yes, then call place_order.',
      { guidance: 'Never invent a confirmation id.' },
      400,
    );
  }

  // Load the live cart first: its hash is what the permit is checked against.
  const cart = await prisma.cart.findFirst({
    where: { userId: profile.userId, status: 'ACTIVE' },
    include: { items: { include: { dish: true } }, restaurant: true },
  });
  const liveHash = hashCart(
    (cart?.items ?? []).map((i) => ({ dishId: i.dishId, qty: i.qty, unitPrice: i.unitPrice })),
  );

  const row = await prisma.confirmation.findUnique({ where: { id: confirmationId } });
  const stored: StoredConfirmation | null = row
    ? {
        id: row.id,
        userId: row.userId,
        cartId: row.cartId,
        cartHash: row.cartHash,
        total: row.total,
        expiresAt: row.expiresAt,
        signature: row.signature,
        usedAt: row.usedAt,
        highValue: row.highValue,
      }
    : null;

  const check = validateConfirmation({
    stored,
    callerUserId: profile.userId,
    liveCartHash: liveHash,
    highValueAck: Boolean(args.highValueAck),
  });
  if (!check.ok) {
    throw new ToolError(
      check.failure ?? 'CONFIRMATION_INVALID',
      check.message ?? 'Confirmation rejected.',
      {
        confirmation_id: confirmationId,
        ...(check.failure === 'HIGH_VALUE_UNACKNOWLEDGED'
          ? { total: stored?.total, threshold: env.highValueThreshold, required_arg: 'high_value_ack' }
          : {}),
      },
      409,
    );
  }

  if (!cart || cart.items.length === 0 || !cart.restaurant) {
    throw new ToolError('CART_EMPTY', 'There is nothing in the cart to order.', {}, 409);
  }

  // Re-run the guardrails. The permit proves the user approved *this* cart; it does not prove the
  // cart is still safe, because the profile may have changed since the preview.
  const revalidated = await revalidateCart(profile);
  if (!revalidated.ok) {
    throw new ToolError(
      revalidated.violations[0].code === 'ALLERGEN_BLOCKED' ? 'ALLERGEN_BLOCKED' : 'DIET_BLOCKED',
      `Cannot place this order: ${revalidated.violations.map((v) => v.reason).join(' ')}`,
      { violations: revalidated.violations },
      422,
    );
  }

  if (!isOpenNow(cart.restaurant.openHours, cart.restaurant.isOpen)) {
    throw new ToolError(
      'RESTAURANT_CLOSED',
      closedReason(cart.restaurant.name, cart.restaurant.openHours, cart.restaurant.isOpen),
      { restaurant_id: cart.restaurantId },
      409,
    );
  }

  const view = await viewCart(profile);
  const placedAt = new Date();
  const etaMinutes = view.eta_minutes ?? 35;
  const orderId = `ord_${randomBytes(8).toString('hex')}`;

  const items: CartItemView[] = view.items;

  // One transaction: the permit is spent, the order exists, and the cart is closed, or none of it
  // happened. This is what makes replay impossible rather than merely unlikely.
  const order = await prisma.$transaction(async (tx) => {
    const spend = await tx.confirmation.updateMany({
      where: { id: confirmationId, usedAt: null },
      data: { usedAt: placedAt },
    });
    if (spend.count !== 1) {
      // Lost a race with a concurrent place_order using the same id.
      throw new ToolError(
        'CONFIRMATION_ALREADY_USED',
        'That confirmation was just used by another request.',
        { confirmation_id: confirmationId },
        409,
      );
    }

    const created = await tx.order.create({
      data: {
        id: orderId,
        userId: profile.userId,
        restaurantId: cart.restaurantId!,
        itemsJson: JSON.stringify(items),
        subtotal: view.subtotal,
        deliveryFee: view.delivery_fee,
        total: view.total,
        status: 'PLACED',
        etaMinutes,
        scheduleJson: JSON.stringify(buildSchedule(etaMinutes, placedAt)),
        addressLine: profile.addressLine,
        placedAt,
        events: { create: { status: 'PLACED', note: STATUS_NOTES.PLACED, at: placedAt } },
      },
      include: { restaurant: true, events: true },
    });

    // shareCode is cleared with the same write: a group link forwarded to a chat group must
    // not stay live once the order is placed, or a late addition would join a paid order.
    await tx.cart.update({
      where: { id: cart.id },
      data: { status: 'ORDERED', shareCode: null },
    });
    return created;
  });

  bus.publishOrderStatus({
    type: 'order_status',
    userId: profile.userId,
    orderId: order.id,
    status: 'PLACED',
    note: STATUS_NOTES.PLACED,
    minutesRemaining: etaMinutes,
    at: placedAt.toISOString(),
  });

  // A fresh ACTIVE cart, so the next request starts clean.
  await prisma.cart.create({ data: { userId: profile.userId, status: 'ACTIVE' } });

  return orderView(order, new Date());
}

// ---------------------------------------------------------------------------
// track_order / cancel_order
// ---------------------------------------------------------------------------

type OrderWithRels = Awaited<ReturnType<typeof loadOrder>>;

async function loadOrder(userId: string, orderId?: string) {
  const order = orderId
    ? await prisma.order.findFirst({
        where: { id: orderId, userId },
        include: { restaurant: true, events: { orderBy: { at: 'asc' } } },
      })
    : await prisma.order.findFirst({
        where: { userId },
        orderBy: { placedAt: 'desc' },
        include: { restaurant: true, events: { orderBy: { at: 'asc' } } },
      });
  if (!order) {
    // Same 404 whether the order does not exist or belongs to someone else: per-user isolation
    // must not be observable.
    throw new ToolError(
      'ORDER_NOT_FOUND',
      orderId ? `No order ${orderId} for this user.` : 'You have no orders yet.',
      { order_id: orderId ?? null },
      404,
    );
  }
  return order;
}

export function orderView(order: NonNullable<OrderWithRels>, now: Date = new Date()) {
  const status = statusAt(order, now);
  const schedule = parseJson<OrderSchedule | null>(order.scheduleJson, null);

  // Timeline from persisted events, topped up with milestones already past that the ticker has
  // not written yet. Readers never see a stale timeline.
  const seen = new Set(order.events.map((e) => e.status));
  const timeline = order.events.map((e) => ({
    status: e.status as OrderStatus,
    at: e.at.toISOString(),
    note: e.note,
  }));
  if (schedule && status !== 'CANCELLED') {
    for (const s of PROGRESSION) {
      const ts = schedule[s as keyof OrderSchedule];
      if (!seen.has(s) && ts && new Date(ts).getTime() <= now.getTime()) {
        timeline.push({ status: s, at: ts, note: STATUS_NOTES[s] });
      }
    }
    timeline.sort((a, b) => a.at.localeCompare(b.at));
  }

  return {
    order_id: order.id,
    status,
    restaurant_id: order.restaurantId,
    restaurant_name: order.restaurant.name,
    items: parseJson<CartItemView[]>(order.itemsJson, []),
    subtotal: order.subtotal,
    delivery_fee: order.deliveryFee,
    total: order.total,
    currency: 'INR' as const,
    eta_minutes: order.etaMinutes,
    minutes_remaining: status === 'DELIVERED' || status === 'CANCELLED' ? 0 : minutesRemaining(order, now),
    placed_at: order.placedAt.toISOString(),
    address_line: order.addressLine,
    can_cancel: CANCELLABLE_STATUSES.includes(status),
    timeline,
    next_status: status === 'DELIVERED' || status === 'CANCELLED'
      ? null
      : PROGRESSION[PROGRESSION.indexOf(status) + 1] ?? null,
  };
}

export async function trackOrder(userId: string, orderId?: string) {
  const order = await loadOrder(userId, orderId);
  return orderView(order!, new Date());
}

export async function listOrders(userId: string, limit = 10) {
  const orders = await prisma.order.findMany({
    where: { userId },
    orderBy: { placedAt: 'desc' },
    take: Math.min(limit, 50),
    include: { restaurant: true, events: { orderBy: { at: 'asc' } } },
  });
  const now = new Date();
  return orders.map((o) => orderView(o, now));
}

export async function cancelOrder(userId: string, orderId: string, reason?: string) {
  const order = await loadOrder(userId, orderId);
  const now = new Date();
  const status = statusAt(order!, now);

  if (!CANCELLABLE_STATUSES.includes(status)) {
    throw new ToolError(
      'ORDER_NOT_CANCELLABLE',
      status === 'CANCELLED'
        ? 'That order is already cancelled.'
        : status === 'DELIVERED'
          ? 'That order has already been delivered.'
          : 'The rider has already picked this order up, so it can no longer be cancelled. Contact support for a refund.',
      { order_id: orderId, status },
      409,
    );
  }

  const note = reason?.trim() ? `Cancelled: ${reason.trim()}` : STATUS_NOTES.CANCELLED;
  const updated = await prisma.order.update({
    where: { id: orderId },
    data: {
      status: 'CANCELLED',
      cancelledAt: now,
      events: { create: { status: 'CANCELLED', note, at: now } },
    },
    include: { restaurant: true, events: { orderBy: { at: 'asc' } } },
  });

  bus.publishOrderStatus({
    type: 'order_status',
    userId,
    orderId,
    status: 'CANCELLED',
    note,
    minutesRemaining: 0,
    at: now.toISOString(),
  });

  return orderView(updated, now);
}

// ---------------------------------------------------------------------------
// The ticker: persists transitions and pushes them. Read correctness never depends on it.
// ---------------------------------------------------------------------------

let timer: NodeJS.Timeout | null = null;

export function startOrderSimulator(intervalMs = 2000) {
  if (timer) return;
  timer = setInterval(() => {
    void tickOnce().catch((err) => console.error('[simulator]', err));
  }, intervalMs);
  // Do not hold the process open in scripts and tests.
  timer.unref?.();
}

export function stopOrderSimulator() {
  if (timer) clearInterval(timer);
  timer = null;
}

export async function tickOnce(now: Date = new Date()) {
  const live = await prisma.order.findMany({
    where: { status: { notIn: ['DELIVERED', 'CANCELLED'] } },
    include: { events: true },
  });

  for (const order of live) {
    const current = statusAt(order, now);
    if (current === order.status) continue;

    // Backfill every milestone crossed since the last tick, so a paused process does not swallow
    // intermediate states.
    const from = PROGRESSION.indexOf(order.status as OrderStatus);
    const to = PROGRESSION.indexOf(current);
    const schedule = parseJson<OrderSchedule | null>(order.scheduleJson, null);
    const already = new Set(order.events.map((e) => e.status));

    for (let i = from + 1; i <= to; i++) {
      const s = PROGRESSION[i];
      if (already.has(s)) continue;
      const at = schedule ? new Date(schedule[s as keyof OrderSchedule]) : now;
      await prisma.orderEvent.create({
        data: { orderId: order.id, status: s, note: STATUS_NOTES[s], at },
      });
      bus.publishOrderStatus({
        type: 'order_status',
        userId: order.userId,
        orderId: order.id,
        status: s,
        note: STATUS_NOTES[s],
        minutesRemaining: minutesRemaining(order, now),
        at: at.toISOString(),
      });
    }

    await prisma.order.update({ where: { id: order.id }, data: { status: current } });
  }
}
