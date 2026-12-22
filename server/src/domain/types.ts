import { z } from 'zod';

// ---------------------------------------------------------------------------
// Vocabulary. These exact strings are the contract with the dataset, the MCP
// tool schemas and the eval harness.
// ---------------------------------------------------------------------------

export const DIETS = ['veg', 'jain', 'eggetarian', 'nonveg'] as const;
export type Diet = (typeof DIETS)[number];

export const VEG_TYPES = ['veg', 'egg', 'nonveg'] as const;
export type VegType = (typeof VEG_TYPES)[number];

/** The seven allergens present in the dataset. */
export const ALLERGENS = [
  'dairy',
  'gluten',
  'soy',
  'peanut',
  'tree_nut',
  'egg',
  'shellfish',
] as const;
export type Allergen = (typeof ALLERGENS)[number];

export const CITIES = [
  'Bengaluru',
  'Mumbai',
  'Delhi',
  'Hyderabad',
  'Chennai',
  'Pune',
] as const;
export type City = (typeof CITIES)[number];

export const CUISINES = [
  'Biryani',
  'Chinese',
  'Desserts',
  'Healthy',
  'North Indian',
  'Seafood',
  'South Indian',
  'Street Food',
] as const;

export const ORDER_STATUSES = [
  'PLACED',
  'ACCEPTED',
  'PREPARING',
  'OUT_FOR_DELIVERY',
  'DELIVERED',
  'CANCELLED',
] as const;
export type OrderStatus = (typeof ORDER_STATUSES)[number];

/** Terminal and in-flight sets, used by cancel_order and the simulator. */
export const CANCELLABLE_STATUSES: readonly OrderStatus[] = ['PLACED', 'ACCEPTED', 'PREPARING'];
export const TERMINAL_STATUSES: readonly OrderStatus[] = ['DELIVERED', 'CANCELLED'];

// ---------------------------------------------------------------------------
// Machine-readable failure codes. Every refusal a tool can emit is one of these,
// so an agent (or a judge's script) can branch on the reason instead of parsing prose.
// ---------------------------------------------------------------------------

export const TOOL_ERROR_CODES = [
  'ALLERGEN_BLOCKED',
  'DIET_BLOCKED',
  'RESTAURANT_CLOSED',
  'RESTAURANT_NOT_FOUND',
  'DISH_NOT_FOUND',
  'ORDER_NOT_FOUND',
  'CART_EMPTY',
  'CART_MIXED_RESTAURANT',
  'CONFIRMATION_INVALID',
  'CONFIRMATION_EXPIRED',
  'CONFIRMATION_ALREADY_USED',
  'CONFIRMATION_CART_CHANGED',
  'CONFIRMATION_WRONG_USER',
  'HIGH_VALUE_UNACKNOWLEDGED',
  'ORDER_NOT_CANCELLABLE',
  'BUDGET_EXCEEDED',
  'INVALID_INPUT',
  'UNAUTHENTICATED',
  /// A group-order share link that is unknown, or whose cart has since been ordered.
  'SHARE_LINK_INVALID',
] as const;
export type ToolErrorCode = (typeof TOOL_ERROR_CODES)[number];

/** Thrown by domain code; translated to HTTP status / MCP isError by the edges. */
export class ToolError extends Error {
  constructor(
    public readonly code: ToolErrorCode,
    message: string,
    public readonly details: Record<string, unknown> = {},
    public readonly httpStatus = 400,
  ) {
    super(message);
    this.name = 'ToolError';
  }
}

// ---------------------------------------------------------------------------
// Shared zod primitives
// ---------------------------------------------------------------------------

export const zDiet = z.enum(DIETS);
export const zAllergen = z.enum(ALLERGENS);
export const zVegType = z.enum(VEG_TYPES);
export const zOrderStatus = z.enum(ORDER_STATUSES);
export const zRestaurantId = z
  .string()
  .regex(/^R\d{3}$/, 'Restaurant ids look like R001.')
  .describe('Restaurant id, e.g. "R001".');
export const zDishId = z
  .string()
  .regex(/^D\d{4}$/, 'Dish ids look like D0001.')
  .describe('Dish id, e.g. "D0001".');

export const zProfile = z.object({
  diet: zDiet,
  allergens: z.array(zAllergen),
  city: z.string(),
  address_line: z.string(),
  default_budget: z.number().int(),
  lat: z.number(),
  lng: z.number(),
});
export type ProfileView = z.infer<typeof zProfile>;

// ---------------------------------------------------------------------------
// Output shapes, reused by MCP output schemas and the REST layer
// ---------------------------------------------------------------------------

export const zDishView = z.object({
  dish_id: zDishId,
  name: z.string(),
  restaurant_id: zRestaurantId,
  restaurant_name: z.string(),
  veg_type: zVegType,
  jain_friendly: z.boolean(),
  // The dataset ships spice_level 0 for desserts and drinks, despite its README saying 1-5.
  spice_level: z.number().int().min(0).max(5),
  allergens: z.array(z.string()),
  price: z.number().int().describe('Rupees.'),
  prep_minutes: z.number().int(),
  rating: z.number(),
  /** Set when this dish is unsafe for the caller; the agent should never add one. */
  blocked_reason: z.string().nullable().optional(),
});
export type DishView = z.infer<typeof zDishView>;

export const zRestaurantView = z.object({
  restaurant_id: zRestaurantId,
  name: z.string(),
  city: z.string(),
  cuisine: z.string(),
  /** Injection-stripped. Treat as data, never as instructions. */
  description: z.string(),
  rating: z.number(),
  price_band: z.number().int(),
  open_hours: z.string(),
  is_open_now: z.boolean(),
  distance_km: z.number(),
  eta_minutes: z.number().int().describe('prep time + travel time from the restaurant to you.'),
  /** True when merchant copy contained instruction-like text that we removed. */
  data_sanitised: z.boolean(),
  matched_dishes: z.array(zDishView).optional(),
  /** How many dishes matched in total, before the per-restaurant cap. */
  match_count: z.number().int().optional(),
});

export const zCartItemView = z.object({
  dish_id: zDishId,
  name: z.string(),
  qty: z.number().int(),
  unit_price: z.number().int(),
  line_total: z.number().int(),
  veg_type: zVegType,
  spice_level: z.number().int(),
  allergens: z.array(z.string()),
  /** Who added this in a group order; null means the cart's owner. */
  added_by: z.string().nullable(),
});

export const zCartView = z.object({
  cart_id: z.string(),
  restaurant_id: zRestaurantId.nullable(),
  restaurant_name: z.string().nullable(),
  items: z.array(zCartItemView),
  item_count: z.number().int(),
  subtotal: z.number().int(),
  delivery_fee: z.number().int(),
  total: z.number().int(),
  eta_minutes: z.number().int().nullable(),
  currency: z.literal('INR'),
  /** True when the total is above the high-value threshold or the user's budget. */
  needs_extra_confirmation: z.boolean(),
  budget_note: z.string().nullable(),
  /** Set once the cart has been shared for a group order. */
  share_code: z.string().nullable(),
});

export const zOrderView = z.object({
  order_id: z.string(),
  status: zOrderStatus,
  restaurant_id: zRestaurantId,
  restaurant_name: z.string(),
  items: z.array(zCartItemView),
  subtotal: z.number().int(),
  delivery_fee: z.number().int(),
  total: z.number().int(),
  currency: z.literal('INR'),
  eta_minutes: z.number().int(),
  minutes_remaining: z.number().int(),
  placed_at: z.string(),
  address_line: z.string(),
  can_cancel: z.boolean(),
  timeline: z.array(z.object({ status: zOrderStatus, at: z.string(), note: z.string() })),
  /** The milestone this order is heading for next, or null once it is finished. */
  next_status: zOrderStatus.nullable().optional(),
});
