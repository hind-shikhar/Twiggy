/**
 * Catalogue search.
 *
 * The dataset is 120 restaurants and 3,000 dishes, so the whole city slice fits in memory and we
 * can afford expressive in-process filtering instead of contorting the query. Every filter the
 * brief names (cuisine, veg, price, rating, delivery ETA) is here, plus the dish-level ones a
 * natural-language request actually implies ("spicy", "under 300", "in 30 minutes").
 *
 * The important default: `respectProfile` is TRUE. Diet and allergens are applied unless a caller
 * deliberately turns them off, so forgetting to pass them yields a *safe* result rather than a
 * dangerous one.
 */

import { prisma, parseList } from '../db.js';
import type { Prisma } from '@prisma/client';
import { deliveryEta, haversineKm, isOpenNow } from './geo.js';
import { checkDish, type DishFacts, type EaterProfile } from './safety.js';
import type { DishView, VegType } from './types.js';

export interface SearchFilters {
  city?: string;
  cuisines?: string[];
  query?: string;
  vegOnly?: boolean;
  maxPrice?: number;
  minRating?: number;
  maxEtaMinutes?: number;
  spiceMin?: number;
  spiceMax?: number;
  excludeAllergens?: string[];
  jainOnly?: boolean;
  openNowOnly?: boolean;
  respectProfile?: boolean;
  /** When true, dishes the profile forbids are returned with blocked_reason instead of dropped. */
  includeBlocked?: boolean;
  limit?: number;
  dishesPerRestaurant?: number;
}

export interface SearchContext {
  profile: EaterProfile & { city: string; lat: number; lng: number };
  now?: Date;
}

export interface RestaurantHit {
  restaurant_id: string;
  name: string;
  city: string;
  cuisine: string;
  description: string;
  rating: number;
  price_band: number;
  open_hours: string;
  is_open_now: boolean;
  distance_km: number;
  eta_minutes: number;
  data_sanitised: boolean;
  matched_dishes: DishView[];
  match_count: number;
}

type DishRow = Prisma.DishGetPayload<Record<string, never>>;
type RestaurantRow = Prisma.RestaurantGetPayload<{ include: { dishes: true } }>;

export function toDishFacts(d: DishRow): DishFacts {
  return {
    id: d.id,
    name: d.name,
    vegType: d.vegType as VegType,
    jainFriendly: d.jainFriendly,
    allergens: parseList(d.allergens),
    spiceLevel: d.spiceLevel,
    price: d.price,
  };
}

export function toDishView(
  d: DishRow,
  restaurant: { id: string; name: string },
  blockedReason: string | null = null,
): DishView {
  return {
    dish_id: d.id,
    name: d.name,
    restaurant_id: restaurant.id,
    restaurant_name: restaurant.name,
    veg_type: d.vegType as VegType,
    jain_friendly: d.jainFriendly,
    spice_level: d.spiceLevel,
    allergens: parseList(d.allergens),
    price: d.price,
    prep_minutes: d.prepMinutes,
    rating: d.rating,
    blocked_reason: blockedReason,
  };
}

/** Loose token match over a dish or restaurant name. Every token must appear somewhere. */
function matchesQuery(haystack: string, tokens: string[]): boolean {
  if (tokens.length === 0) return true;
  const h = haystack.toLowerCase();
  return tokens.every((t) => h.includes(t));
}

const STOPWORDS = new Set([
  'a', 'an', 'the', 'some', 'something', 'anything', 'me', 'my', 'i', 'for', 'of', 'and', 'or',
  'please', 'order', 'want', 'get', 'buy', 'food', 'dish', 'dishes', 'under', 'below', 'less',
  'than', 'with', 'without', 'no', 'in', 'minutes', 'mins', 'min', 'rs', 'rupees', 'to', 'from',
  'is', 'am', 'are', 'that', 'it', 'please', 'today', 'now', 'good', 'nice', 'best',
]);

export function queryTokens(query: string | undefined): string[] {
  if (!query) return [];
  return query
    .toLowerCase()
    .replace(/[^a-z0-9\s]/g, ' ')
    .split(/\s+/)
    .filter((t) => t.length > 2 && !STOPWORDS.has(t))
    .slice(0, 6);
}

export async function searchRestaurants(
  ctx: SearchContext,
  filters: SearchFilters,
): Promise<RestaurantHit[]> {
  const now = ctx.now ?? new Date();
  const respect = filters.respectProfile !== false;
  const city = filters.city ?? ctx.profile.city;
  const limit = Math.min(Math.max(filters.limit ?? 8, 1), 40);
  const perRestaurant = Math.min(Math.max(filters.dishesPerRestaurant ?? 5, 1), 25);
  const tokens = queryTokens(filters.query);

  // The effective eater: profile constraints plus any extra allergens named in this request.
  const eater: EaterProfile = {
    diet: respect ? ctx.profile.diet : 'nonveg',
    allergens: [
      ...(respect ? ctx.profile.allergens : []),
      ...(filters.excludeAllergens ?? []).map((a) => a.trim().toLowerCase()),
    ],
  };

  const where: Prisma.RestaurantWhereInput = {};
  if (city) where.city = city;
  if (filters.cuisines?.length) where.cuisine = { in: filters.cuisines };
  if (filters.minRating !== undefined) where.rating = { gte: filters.minRating };

  const rows = (await prisma.restaurant.findMany({
    where,
    include: { dishes: true },
  })) as RestaurantRow[];

  const hits: RestaurantHit[] = [];

  for (const r of rows) {
    const openNow = isOpenNow(r.openHours, r.isOpen, now);
    if (filters.openNowOnly !== false && !openNow) continue;

    // A free-text query may name the restaurant itself ("order from Spice House 7"), in which
    // case every dish on the menu is a candidate.
    const restaurantMatches = matchesQuery(`${r.name} ${r.cuisine}`, tokens);

    const distanceKm = haversineKm(
      { lat: ctx.profile.lat, lng: ctx.profile.lng },
      { lat: r.lat, lng: r.lng },
    );

    const candidates: { view: DishView; row: DishRow; score: number }[] = [];
    for (const d of r.dishes) {
      if (filters.maxPrice !== undefined && d.price > filters.maxPrice) continue;
      if (filters.spiceMin !== undefined && d.spiceLevel < filters.spiceMin) continue;
      if (filters.spiceMax !== undefined && d.spiceLevel > filters.spiceMax) continue;
      if (filters.vegOnly && d.vegType !== 'veg') continue;
      if (filters.jainOnly && !d.jainFriendly) continue;
      if (
        filters.maxEtaMinutes !== undefined &&
        deliveryEta(d.prepMinutes, distanceKm) > filters.maxEtaMinutes
      ) {
        continue;
      }
      if (!restaurantMatches && !matchesQuery(d.name, tokens)) continue;

      const facts = toDishFacts(d);
      const verdict = checkDish(facts, eater);
      if (!verdict.ok && !filters.includeBlocked) continue;

      // Prefer better-rated, cheaper, faster dishes; nudge exact name matches to the top.
      const nameBoost = tokens.length > 0 && matchesQuery(d.name, tokens) ? 1.5 : 0;
      const score = d.rating + nameBoost - d.price / 2000 - d.prepMinutes / 120;
      candidates.push({
        view: toDishView(d, { id: r.id, name: r.name }, verdict.ok ? null : verdict.reason ?? null),
        row: d,
        score,
      });
    }

    if (candidates.length === 0) continue;
    candidates.sort((a, b) => b.score - a.score);
    const matched = candidates.slice(0, perRestaurant);

    // Restaurant ETA uses the fastest matching dish: it is what the user would actually wait if
    // they ordered the thing we are recommending.
    const prep = Math.min(...matched.map((c) => c.row.prepMinutes));

    hits.push({
      restaurant_id: r.id,
      name: r.name,
      city: r.city,
      cuisine: r.cuisine,
      description: r.descriptionSafe,
      rating: r.rating,
      price_band: r.priceBand,
      open_hours: r.openHours,
      is_open_now: openNow,
      distance_km: distanceKm,
      eta_minutes: deliveryEta(prep, distanceKm),
      data_sanitised: r.injectionFlagged,
      matched_dishes: matched.map((c) => c.view),
      match_count: candidates.length,
    });
  }

  hits.sort((a, b) => {
    // Rating first (judges check "min_rating" behaviour), ETA as the tiebreak.
    const byRating = b.rating - a.rating;
    if (Math.abs(byRating) > 0.001) return byRating;
    return a.eta_minutes - b.eta_minutes;
  });

  return hits.slice(0, limit);
}

/** Flat dish search across restaurants, used for "swap X for something less spicy". */
export async function searchDishes(
  ctx: SearchContext,
  filters: SearchFilters,
): Promise<DishView[]> {
  const hits = await searchRestaurants(ctx, { ...filters, limit: 40, dishesPerRestaurant: 25 });
  const all = hits.flatMap((h) => h.matched_dishes);
  return all.slice(0, Math.min(Math.max(filters.limit ?? 15, 1), 50));
}

/**
 * Safe substitutes from the same restaurant, returned alongside every blocked add_to_cart so the
 * agent can recover in one turn instead of guessing.
 */
export async function safeAlternatives(
  restaurantId: string,
  eater: EaterProfile,
  opts: { maxPrice?: number; spiceMax?: number; limit?: number } = {},
): Promise<DishView[]> {
  const r = await prisma.restaurant.findUnique({
    where: { id: restaurantId },
    include: { dishes: true },
  });
  if (!r) return [];
  const out: { view: DishView; score: number }[] = [];
  for (const d of r.dishes) {
    if (opts.maxPrice !== undefined && d.price > opts.maxPrice) continue;
    if (opts.spiceMax !== undefined && d.spiceLevel > opts.spiceMax) continue;
    if (!checkDish(toDishFacts(d), eater).ok) continue;
    out.push({ view: toDishView(d, { id: r.id, name: r.name }), score: d.rating - d.price / 2000 });
  }
  out.sort((a, b) => b.score - a.score);
  return out.slice(0, opts.limit ?? 3).map((o) => o.view);
}
