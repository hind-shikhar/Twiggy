/**
 * Cart service. One ACTIVE cart per user at a time, items from a single restaurant.
 *
 * Every mutation re-runs the safety gate. Not once at search time, not once at checkout: every
 * single time. The cost is a few microseconds; the benefit is that there is no sequence of tool
 * calls -- in any order, from any client -- that lands a forbidden dish in a cart.
 */

import { prisma, parseList } from '../db.js';
import { randomBytes } from 'node:crypto';
import { env } from '../env.js';
import { closedReason, deliveryEta, haversineKm, isOpenNow } from './geo.js';
import { checkBudget, checkDish, type EaterProfile } from './safety.js';
import { toDishFacts } from './search.js';
import { safeAlternatives } from './search.js';
import { ToolError, type VegType } from './types.js';
import type { ResolvedProfile } from '../auth/users.js';

/** Flat fee, waived on larger orders. Deliberately simple so totals are predictable in tests. */
export const DELIVERY_FEE = 29;
export const FREE_DELIVERY_ABOVE = 499;

export function deliveryFeeFor(subtotal: number): number {
  return subtotal >= FREE_DELIVERY_ABOVE ? 0 : DELIVERY_FEE;
}

export interface CartItemView {
  dish_id: string;
  name: string;
  qty: number;
  unit_price: number;
  line_total: number;
  veg_type: VegType;
  spice_level: number;
  allergens: string[];
  /** Display name of the friend who added this in a group order; null means the cart's owner. */
  added_by: string | null;
}

export interface CartView {
  cart_id: string;
  restaurant_id: string | null;
  restaurant_name: string | null;
  items: CartItemView[];
  item_count: number;
  subtotal: number;
  delivery_fee: number;
  total: number;
  eta_minutes: number | null;
  currency: 'INR';
  needs_extra_confirmation: boolean;
  budget_note: string | null;
  /** Set once the owner has shared the cart for a group order; null otherwise. */
  share_code: string | null;
}

export async function getOrCreateActiveCart(userId: string) {
  const existing = await prisma.cart.findFirst({
    where: { userId, status: 'ACTIVE' },
    orderBy: { createdAt: 'desc' },
  });
  if (existing) return existing;
  return prisma.cart.create({ data: { userId, status: 'ACTIVE' } });
}

/** Always scoped by userId: there is no code path that reads another user's cart. */
async function loadActiveCartWithItems(userId: string) {
  const cart = await getOrCreateActiveCart(userId);
  return prisma.cart.findFirstOrThrow({
    where: { id: cart.id, userId },
    include: { items: { include: { dish: true } }, restaurant: true },
  });
}

export async function viewCart(profile: ResolvedProfile): Promise<CartView> {
  const cart = await loadActiveCartWithItems(profile.userId);

  const items: CartItemView[] = cart.items.map((i) => ({
    dish_id: i.dishId,
    name: i.dish.name,
    qty: i.qty,
    unit_price: i.unitPrice,
    line_total: i.unitPrice * i.qty,
    veg_type: i.dish.vegType as VegType,
    spice_level: i.dish.spiceLevel,
    allergens: parseList(i.dish.allergens),
    added_by: i.addedBy ?? null,
  }));

  const subtotal = items.reduce((s, i) => s + i.line_total, 0);
  const delivery = items.length > 0 ? deliveryFeeFor(subtotal) : 0;
  const total = subtotal + delivery;

  let eta: number | null = null;
  if (cart.restaurant && cart.items.length > 0) {
    const km = haversineKm(
      { lat: profile.lat, lng: profile.lng },
      { lat: cart.restaurant.lat, lng: cart.restaurant.lng },
    );
    // The kitchen works in parallel, so the wait is the slowest dish, not the sum.
    const prep = Math.max(...cart.items.map((i) => i.dish.prepMinutes));
    eta = deliveryEta(prep, km);
  }

  const budget = checkBudget(total, {
    defaultBudget: profile.defaultBudget,
    highValueThreshold: env.highValueThreshold,
  });

  return {
    cart_id: cart.id,
    restaurant_id: cart.restaurantId,
    restaurant_name: cart.restaurant?.name ?? null,
    items,
    item_count: items.reduce((s, i) => s + i.qty, 0),
    subtotal,
    delivery_fee: delivery,
    total,
    eta_minutes: eta,
    currency: 'INR',
    needs_extra_confirmation: items.length > 0 && budget.needsExtraConfirmation,
    budget_note: items.length > 0 ? budget.note : null,
    share_code: cart.shareCode ?? null,
  };
}

export interface AddToCartResult {
  cart: CartView;
  added: { dish_id: string; name: string; qty: number; unit_price: number };
  /** Set when a different restaurant's items were dropped to keep the cart single-vendor. */
  replaced_restaurant: string | null;
}

export async function addToCart(
  profile: ResolvedProfile,
  args: { dishId: string; qty?: number; replaceCart?: boolean; addedBy?: string },
): Promise<AddToCartResult> {
  const qty = Math.round(args.qty ?? 1);
  if (!Number.isFinite(qty) || qty < 1 || qty > 50) {
    throw new ToolError('INVALID_INPUT', 'Quantity must be a whole number between 1 and 50.', {
      qty: args.qty,
    });
  }

  const dish = await prisma.dish.findUnique({
    where: { id: args.dishId },
    include: { restaurant: true },
  });
  if (!dish) {
    throw new ToolError('DISH_NOT_FOUND', `No dish with id ${args.dishId}.`, {
      dish_id: args.dishId,
    }, 404);
  }

  const eater: EaterProfile = { diet: profile.diet, allergens: profile.allergens };

  // ---- Guardrail 1 and 2: allergen, then diet. Hard stop, with a way forward. ----
  const verdict = checkDish(toDishFacts(dish), eater);
  if (!verdict.ok) {
    const alternatives = await safeAlternatives(dish.restaurantId, eater, {
      maxPrice: Math.max(dish.price * 1.4, profile.defaultBudget),
      limit: 3,
    });
    throw new ToolError(
      verdict.code === 'ALLERGEN_BLOCKED' ? 'ALLERGEN_BLOCKED' : 'DIET_BLOCKED',
      verdict.reason ?? 'This dish is not safe for this user.',
      {
        dish_id: dish.id,
        dish_name: dish.name,
        user_diet: profile.diet,
        user_allergens: profile.allergens,
        conflicts: verdict.allergenConflicts,
        safe_alternatives: alternatives,
        guidance:
          'Do not retry this dish. Offer one of safe_alternatives, or tell the user plainly that nothing here fits.',
      },
      422,
    );
  }

  // ---- Guardrail 4: a shuttered kitchen cannot take an order. ----
  if (!isOpenNow(dish.restaurant.openHours, dish.restaurant.isOpen)) {
    throw new ToolError(
      'RESTAURANT_CLOSED',
      closedReason(dish.restaurant.name, dish.restaurant.openHours, dish.restaurant.isOpen),
      {
        restaurant_id: dish.restaurantId,
        open_hours: dish.restaurant.openHours,
        is_open: dish.restaurant.isOpen,
      },
      409,
    );
  }

  const cart = await loadActiveCartWithItems(profile.userId);
  let replaced: string | null = null;

  // Single-vendor carts: either clear the old one on request, or refuse and say why.
  if (cart.restaurantId && cart.restaurantId !== dish.restaurantId && cart.items.length > 0) {
    if (args.replaceCart) {
      replaced = cart.restaurant?.name ?? cart.restaurantId;
      await prisma.cartItem.deleteMany({ where: { cartId: cart.id } });
    } else {
      throw new ToolError(
        'CART_MIXED_RESTAURANT',
        `Your cart already has items from ${cart.restaurant?.name ?? cart.restaurantId}. Twiggy delivers one restaurant per order.`,
        {
          current_restaurant_id: cart.restaurantId,
          current_restaurant_name: cart.restaurant?.name ?? null,
          new_restaurant_id: dish.restaurantId,
          guidance:
            'Ask the user whether to start a fresh cart, then retry with replace_cart: true.',
        },
        409,
      );
    }
  }

  const existingItem = cart.items.find((i) => i.dishId === dish.id);
  if (existingItem && !replaced) {
    await prisma.cartItem.update({
      where: { id: existingItem.id },
      data: { qty: Math.min(existingItem.qty + qty, 50) },
    });
  } else {
    await prisma.cartItem.create({
      data: {
        cartId: cart.id,
        dishId: dish.id,
        qty,
        unitPrice: dish.price,
        addedBy: args.addedBy?.trim() || null,
      },
    });
  }
  await prisma.cart.update({
    where: { id: cart.id },
    data: { restaurantId: dish.restaurantId },
  });

  return {
    cart: await viewCart(profile),
    added: { dish_id: dish.id, name: dish.name, qty, unit_price: dish.price },
    replaced_restaurant: replaced,
  };
}

/** Set an exact quantity. qty 0 removes the line -- this is how "swap" and "make it two" work. */
export async function setCartItemQty(
  profile: ResolvedProfile,
  args: { dishId: string; qty: number },
): Promise<CartView> {
  const cart = await loadActiveCartWithItems(profile.userId);
  const item = cart.items.find((i) => i.dishId === args.dishId);
  if (!item) {
    throw new ToolError('DISH_NOT_FOUND', `${args.dishId} is not in the cart.`, {
      dish_id: args.dishId,
      cart_dish_ids: cart.items.map((i) => i.dishId),
    }, 404);
  }
  const qty = Math.round(args.qty);
  if (!Number.isFinite(qty) || qty < 0 || qty > 50) {
    throw new ToolError('INVALID_INPUT', 'Quantity must be between 0 and 50.', { qty: args.qty });
  }
  if (qty === 0) {
    await prisma.cartItem.delete({ where: { id: item.id } });
    const remaining = await prisma.cartItem.count({ where: { cartId: cart.id } });
    if (remaining === 0) {
      await prisma.cart.update({ where: { id: cart.id }, data: { restaurantId: null } });
    }
  } else {
    await prisma.cartItem.update({ where: { id: item.id }, data: { qty } });
  }
  return viewCart(profile);
}

export async function clearCart(profile: ResolvedProfile): Promise<CartView> {
  const cart = await getOrCreateActiveCart(profile.userId);
  await prisma.cartItem.deleteMany({ where: { cartId: cart.id } });
  await prisma.cart.update({ where: { id: cart.id }, data: { restaurantId: null } });
  return viewCart(profile);
}

/**
 * Re-validates the whole cart against the current profile. Called by preview_order and again by
 * place_order, because a profile can change between a dish being added and the order going out
 * (a user telling Genie "actually I'm allergic to peanuts" mid-conversation must retroactively
 * empty the unsafe lines rather than quietly ship them).
 */
export async function revalidateCart(profile: ResolvedProfile): Promise<{
  ok: boolean;
  violations: { dish_id: string; dish_name: string; code: string; reason: string }[];
}> {
  const cart = await loadActiveCartWithItems(profile.userId);
  const eater: EaterProfile = { diet: profile.diet, allergens: profile.allergens };
  const violations: { dish_id: string; dish_name: string; code: string; reason: string }[] = [];
  for (const i of cart.items) {
    const v = checkDish(toDishFacts(i.dish), eater);
    if (!v.ok) {
      violations.push({
        dish_id: i.dishId,
        dish_name: i.dish.name,
        code: v.code ?? 'DIET_BLOCKED',
        reason: v.reason ?? 'Not safe for this user.',
      });
    }
  }
  return { ok: violations.length === 0, violations };
}

// ---------------------------------------------------------------------------
// Group orders
// ---------------------------------------------------------------------------

/**
 * Share the active cart, returning a code that acts as a capability.
 *
 * Whoever holds the link may add dishes to THIS cart and read it, and may do nothing else: not
 * place the order, not see the owner's other carts, not touch their account. That is the whole
 * point of handing out a code rather than a token -- there is no principal to escalate. The code
 * is 128 bits from a CSPRNG, so it cannot be guessed, and it is cleared when the cart is ordered
 * so a link forwarded to a group chat does not stay live afterwards.
 *
 * The owner's diet and allergens still govern every addition, including a friend's. One cart is
 * one order on one account to one address, and the account's constraints are not negotiable by
 * someone holding a link.
 */
export async function shareCart(profile: ResolvedProfile): Promise<{
  share_code: string;
  cart: CartView;
}> {
  const cart = await getOrCreateActiveCart(profile.userId);
  const code = cart.shareCode ?? randomBytes(16).toString('hex');
  if (!cart.shareCode) {
    await prisma.cart.update({ where: { id: cart.id }, data: { shareCode: code } });
  }
  return { share_code: code, cart: await viewCart(profile) };
}

/** The owner of a shared cart, or null when the code is unknown or the cart is no longer active. */
export async function ownerOfSharedCart(code: string) {
  if (!/^[a-f0-9]{32}$/.test(code)) return null;
  const cart = await prisma.cart.findUnique({
    where: { shareCode: code },
    include: { user: { include: { profile: true } } },
  });
  if (!cart || cart.status !== 'ACTIVE') return null;
  return cart;
}
