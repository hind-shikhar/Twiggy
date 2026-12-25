import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';

/* The real search tool over the real dataset; only the database is stood in for. */
const read = (f: string) =>
  JSON.parse(readFileSync(new URL(`../../../data/${f}`, import.meta.url), 'utf8'));

vi.mock('../db.js', () => {
  const dishes = read('dishes.json') as any[];
  const rows = (read('restaurants.json') as any[]).map((r) => ({
    id: r.id,
    name: r.name,
    city: r.city,
    lat: r.lat,
    lng: r.lng,
    cuisine: r.cuisine,
    rating: r.rating,
    priceBand: r.price_band,
    openHours: r.open_hours,
    isOpen: r.is_open,
    descriptionSafe: '',
    injectionFlagged: false,
    dishes: dishes
      .filter((d) => d.restaurant_id === r.id)
      .map((d) => ({
        id: d.id,
        restaurantId: d.restaurant_id,
        name: d.name,
        vegType: d.veg_type,
        jainFriendly: d.jain_friendly,
        spiceLevel: d.spice_level,
        allergens: JSON.stringify(d.allergens),
        price: d.price,
        prepMinutes: d.prep_minutes,
        rating: d.rating,
      })),
  }));
  return {
    prisma: {
      restaurant: {
        findMany: async ({ where }: any) => rows.filter((r) => !where.city || r.city === where.city),
      },
    },
    parseList: (s: string) => JSON.parse(s),
    parseJson: (s: string, fallback: unknown) => {
      try {
        return JSON.parse(s);
      } catch {
        return fallback;
      }
    },
  };
});

const { TOOLS } = await import('./index.js');
const search = TOOLS.find((t) => t.name === 'search_restaurants')!;
const ctx: any = {
  source: 'genie',
  profile: { diet: 'veg', allergens: ['peanut'], city: 'Bengaluru', lat: 12.9716, lng: 77.5946 },
};
const run = (args: Record<string, unknown>) =>
  search.handler(ctx, search.input.parse({ open_now_only: false, ...args }) as never) as Promise<any>;
const dishesOf = (out: any) => out.results.flatMap((r: any) => r.matched_dishes);

describe('"something spicy under Rs 300 in 30 minutes"', () => {
  it('steps down to level 3 and keeps budget and delivery time', async () => {
    const out = await run({ spice_min: 4, max_total_budget: 300, max_eta_minutes: 30 });
    expect(out.relaxed).toEqual(['spice level']);
    expect(dishesOf(out).length).toBeGreaterThan(0);
    for (const d of dishesOf(out)) {
      expect(d.spice_level).toBeGreaterThanOrEqual(3);
      expect(d.price).toBeLessThanOrEqual(271);
    }
    for (const r of out.results) expect(r.eta_minutes).toBeLessThanOrEqual(30);
  });

  it('relaxes nothing when level 4 fits', async () => {
    const out = await run({ spice_min: 4, max_total_budget: 500 });
    expect(out.relaxed).toEqual([]);
    for (const d of dishesOf(out)) expect(d.spice_level).toBeGreaterThanOrEqual(4);
  });
});
