export type Diet = 'veg' | 'jain' | 'eggetarian' | 'nonveg';
export type VegType = 'veg' | 'egg' | 'nonveg';

export const ALLERGENS = ['dairy', 'gluten', 'soy', 'peanut', 'tree_nut', 'egg', 'shellfish'] as const;
export const CITIES = ['Bengaluru', 'Mumbai', 'Delhi', 'Hyderabad', 'Chennai', 'Pune'] as const;

export interface Profile {
  diet: Diet;
  allergens: string[];
  city: string;
  address_line: string;
  default_budget: number;
  lat: number;
  lng: number;
}

export interface CartItem {
  dish_id: string;
  name: string;
  qty: number;
  unit_price: number;
  line_total: number;
  veg_type: VegType;
  spice_level: number;
  allergens: string[];
}

export interface Cart {
  cart_id: string;
  restaurant_id: string | null;
  restaurant_name: string | null;
  items: CartItem[];
  item_count: number;
  subtotal: number;
  delivery_fee: number;
  total: number;
  eta_minutes: number | null;
  needs_extra_confirmation: boolean;
  budget_note: string | null;
}

export interface Preview {
  confirmation_id: string;
  expires_at: string;
  cart: Cart;
  restaurant_id: string;
  restaurant_name: string;
  eta_minutes: number;
  deliver_to: string;
  needs_extra_confirmation: boolean;
  budget_note: string | null;
}

export type OrderStatus =
  | 'PLACED'
  | 'ACCEPTED'
  | 'PREPARING'
  | 'OUT_FOR_DELIVERY'
  | 'DELIVERED'
  | 'CANCELLED';

export interface Order {
  order_id: string;
  status: OrderStatus;
  restaurant_id: string;
  restaurant_name: string;
  items: CartItem[];
  subtotal: number;
  delivery_fee: number;
  total: number;
  eta_minutes: number;
  minutes_remaining: number;
  placed_at: string;
  address_line: string;
  can_cancel: boolean;
  timeline: { status: OrderStatus; at: string; note: string }[];
}

/**
 * A dish as the chat shows it. Mirrors DishCard in server/src/agent/guard.ts.
 *
 * `blocked_reason` is set when the diner's diet or allergens rule the dish out. Those are kept
 * and shown struck through rather than filtered away: the refusal is the most informative thing
 * on the screen, and a silently shortened menu just looks like a thin one.
 */
export interface DishCard {
  dish_id: string;
  name: string;
  price: number;
  rating: number;
  veg_type: VegType;
  spice_level: number;
  restaurant_id: string;
  restaurant_name: string;
  eta_minutes: number | null;
  blocked_reason: string | null;
}

/** Mirrors GenieEvent in server/src/agent/loop.ts. */
export type GenieEvent =
  | { type: 'turn_start'; decision: 'ask' | 'act'; rationale: string }
  | { type: 'status'; text: string }
  | { type: 'text_delta'; delta: string }
  | { type: 'tool_call'; id: string; name: string; args: Record<string, unknown> }
  | { type: 'tool_result'; id: string; name: string; ok: boolean; summary: string; code?: string; durationMs: number }
  | { type: 'results'; dishes: DishCard[]; query: Record<string, unknown> }
  | { type: 'cart'; cart: Cart }
  | { type: 'preview'; preview: Preview }
  | { type: 'order'; order: Order }
  | { type: 'message'; text: string }
  | { type: 'done'; stats: { toolCalls: number; latencyMs: number; model: string; decision: string } }
  | { type: 'error'; message: string }
  | { type: 'session'; session_id: string }
  | { type: 'end' };

export interface TraceStep {
  id: string;
  name: string;
  args: Record<string, unknown>;
  ok?: boolean;
  summary?: string;
  code?: string;
  durationMs?: number;
}

export interface ChatTurn {
  id: string;
  role: 'user' | 'genie';
  text: string;
  /** Dishes the searches in this turn put in front of the diner. */
  dishes?: DishCard[];
  /** The server's own progress line for this turn, e.g. while it prices the cart. */
  status?: string;
  streaming?: boolean;
  error?: boolean;
  decision?: 'ask' | 'act';
  rationale?: string;
  trace: TraceStep[];
  preview?: Preview;
  order?: Order;
  stats?: { toolCalls: number; latencyMs: number; model: string };
}
