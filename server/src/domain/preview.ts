/**
 * preview_order: the only thing in the system that can mint permission to place an order.
 */

import { prisma } from '../db.js';
import { env } from '../env.js';
import { closedReason, isOpenNow } from './geo.js';
import {
  confirmationExpiry,
  hashCart,
  newConfirmationId,
  signConfirmation,
} from './confirmation.js';
import { revalidateCart, viewCart, type CartView } from './cart.js';
import { ToolError } from './types.js';
import type { ResolvedProfile } from '../auth/users.js';

export interface PreviewResult {
  confirmation_id: string;
  expires_at: string;
  expires_in_seconds: number;
  cart: CartView;
  restaurant_id: string;
  restaurant_name: string;
  eta_minutes: number;
  deliver_to: string;
  needs_extra_confirmation: boolean;
  budget_note: string | null;
  /** Spelled out because this is the step agents most often skip. */
  next_step: string;
}

export async function previewOrder(profile: ResolvedProfile): Promise<PreviewResult> {
  const cart = await viewCart(profile);

  if (cart.items.length === 0 || !cart.restaurant_id) {
    throw new ToolError(
      'CART_EMPTY',
      'The cart is empty. Add at least one dish before previewing an order.',
      {},
      409,
    );
  }

  // Guardrails again, before we hand out a permit.
  const revalidated = await revalidateCart(profile);
  if (!revalidated.ok) {
    throw new ToolError(
      revalidated.violations[0].code === 'ALLERGEN_BLOCKED' ? 'ALLERGEN_BLOCKED' : 'DIET_BLOCKED',
      `This cart is not safe to order: ${revalidated.violations.map((v) => v.reason).join(' ')}`,
      {
        violations: revalidated.violations,
        guidance: 'Remove the flagged dishes with update_cart_item qty 0, then preview again.',
      },
      422,
    );
  }

  const restaurant = await prisma.restaurant.findUniqueOrThrow({
    where: { id: cart.restaurant_id },
  });
  if (!isOpenNow(restaurant.openHours, restaurant.isOpen)) {
    throw new ToolError(
      'RESTAURANT_CLOSED',
      closedReason(restaurant.name, restaurant.openHours, restaurant.isOpen),
      { restaurant_id: restaurant.id, open_hours: restaurant.openHours },
      409,
    );
  }

  const items = cart.items.map((i) => ({
    dishId: i.dish_id,
    qty: i.qty,
    unitPrice: i.unit_price,
  }));
  const cartHash = hashCart(items);
  const expiresAt = confirmationExpiry();
  const id = newConfirmationId();
  const claims = {
    id,
    userId: profile.userId,
    cartId: cart.cart_id,
    cartHash,
    total: cart.total,
    expiresAt,
  };

  await prisma.confirmation.create({
    data: {
      ...claims,
      highValue: cart.needs_extra_confirmation,
      signature: signConfirmation(claims),
    },
  });

  return {
    confirmation_id: id,
    expires_at: expiresAt.toISOString(),
    expires_in_seconds: env.confirmationTtlSeconds,
    cart,
    restaurant_id: restaurant.id,
    restaurant_name: restaurant.name,
    eta_minutes: cart.eta_minutes ?? 0,
    deliver_to: profile.addressLine,
    needs_extra_confirmation: cart.needs_extra_confirmation,
    budget_note: cart.budget_note,
    next_step: cart.needs_extra_confirmation
      ? `Show this summary to the user, state the Rs ${cart.total} total explicitly, and get a clear yes. Then call place_order with this confirmation_id AND high_value_ack: true.`
      : 'Show this summary to the user and wait for an explicit yes. Then call place_order with this confirmation_id. Do not call place_order before the user agrees.',
  };
}
