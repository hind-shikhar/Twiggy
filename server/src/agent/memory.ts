/**
 * Preference memory from past orders (brief G2: "your usual from Meghana's?").
 *
 * Derived, not stored: recomputed from the order table each turn, so it can never go stale and
 * there is no extra write path to keep consistent. Three or four short lines go into the prompt.
 */

import { prisma, parseJson } from '../db.js';

interface OrderedItem {
  dish_id: string;
  name: string;
  qty: number;
  unit_price: number;
}

export async function recallPreferences(userId: string): Promise<string[]> {
  const orders = await prisma.order.findMany({
    where: { userId, status: { not: 'CANCELLED' } },
    orderBy: { placedAt: 'desc' },
    take: 12,
    include: { restaurant: { select: { name: true, cuisine: true } } },
  });
  if (orders.length === 0) return [];

  const lines: string[] = [];

  const byRestaurant = new Map<string, number>();
  const byDish = new Map<string, { count: number; dishId: string; restaurant: string }>();
  const byCuisine = new Map<string, number>();
  let spend = 0;

  for (const o of orders) {
    byRestaurant.set(o.restaurant.name, (byRestaurant.get(o.restaurant.name) ?? 0) + 1);
    byCuisine.set(o.restaurant.cuisine, (byCuisine.get(o.restaurant.cuisine) ?? 0) + 1);
    spend += o.total;
    for (const item of parseJson<OrderedItem[]>(o.itemsJson, [])) {
      const key = `${item.name}@@${o.restaurant.name}`;
      const entry = byDish.get(key) ?? { count: 0, dishId: item.dish_id, restaurant: o.restaurant.name };
      entry.count += item.qty;
      byDish.set(key, entry);
    }
  }

  const topRestaurant = [...byRestaurant.entries()].sort((a, b) => b[1] - a[1])[0];
  if (topRestaurant && topRestaurant[1] > 1) {
    lines.push(`Orders from ${topRestaurant[0]} most often (${topRestaurant[1]} of the last ${orders.length}).`);
  }

  const topDish = [...byDish.entries()].sort((a, b) => b[1].count - a[1].count)[0];
  if (topDish) {
    const [key, entry] = topDish;
    const dishName = key.split('@@')[0];
    lines.push(
      `"The usual" is ${dishName} from ${entry.restaurant} (${entry.dishId}), ordered ${entry.count} time(s). Offer it by name, but still preview and wait for a yes.`,
    );
  }

  const topCuisine = [...byCuisine.entries()].sort((a, b) => b[1] - a[1])[0];
  if (topCuisine && byCuisine.size > 1) lines.push(`Leans towards ${topCuisine[0]}.`);

  lines.push(`Typically spends about Rs ${Math.round(spend / orders.length)} an order.`);

  return lines;
}
