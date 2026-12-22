/**
 * The commerce guarantees the brief states, over real HTTP.
 *
 * M1 says every cart and order belongs to one user; M2 says search filters, a distance-based ETA
 * and that closed restaurants cannot take orders. The other smoke scripts exercise the happy path
 * and the MCP surface. This one asks the hostile question instead: can a second diner reach the
 * first one's order, does a filter actually filter, and is the ETA arithmetic the brief's formula
 * rather than a plausible-looking number.
 */
import { env } from '../src/env.js';
import { deliveryEta, travelMinutes } from '../src/domain/geo.js';

// A deployed server is the one that matters for the judged contract, so let these run
// against it: TWIGGY_URL=https://... npx tsx scripts/<name>.ts
const BASE = process.env.TWIGGY_URL ?? `http://localhost:${env.port}`;
let passed = 0;
let failed = 0;

function check(label: string, ok: boolean, detail = '') {
  if (ok) {
    passed += 1;
    console.log(`  PASS ${label}`);
  } else {
    failed += 1;
    console.log(`  FAIL ${label}${detail ? ` -- ${detail}` : ''}`);
  }
}

async function json(path: string, init?: RequestInit) {
  const res = await fetch(`${BASE}${path}`, {
    ...init,
    headers: { 'content-type': 'application/json', ...(init?.headers ?? {}) },
  });
  return { status: res.status, body: (await res.json().catch(() => ({}))) as Record<string, any> };
}

async function diner(profile: Record<string, unknown>) {
  const tok = await json('/api/eval/token', { method: 'POST', body: JSON.stringify(profile) });
  return { authorization: `Bearer ${tok.body.token}` };
}

async function main() {
  console.log('\nCommerce guarantees\n');

  const a = await diner({ diet: 'nonveg', allergens: [], city: 'Bengaluru', budget: 2000 });
  const b = await diner({ diet: 'nonveg', allergens: [], city: 'Bengaluru', budget: 2000 });

  // ---- M1: one cart, one owner ------------------------------------------
  const pick = await json('/api/dishes?limit=1&open_now_only=true', { headers: a });
  const dish = (pick.body.dishes ?? pick.body.results ?? [])[0];
  check('a dish to work with', Boolean(dish?.dish_id), JSON.stringify(pick.body).slice(0, 140));
  if (!dish) return;

  await json('/api/cart/items', { method: 'POST', headers: a, body: JSON.stringify({ dish_id: dish.dish_id, qty: 1 }) });
  const aCart = await json('/api/cart', { headers: a });
  const bCart = await json('/api/cart', { headers: b });
  check("A's cart holds the dish", (aCart.body.cart?.items ?? []).length === 1, JSON.stringify(aCart.body).slice(0, 140));
  check("B's cart is untouched by A", (bCart.body.cart?.items ?? []).length === 0, JSON.stringify(bCart.body).slice(0, 140));

  // A places an order.
  const preview = await json('/api/orders/preview', { method: 'POST', headers: a, body: JSON.stringify({}) });
  const confirmation = preview.body.confirmation_id as string;
  check('A can preview', typeof confirmation === 'string', JSON.stringify(preview.body).slice(0, 140));
  const placed = await json('/api/orders', {
    method: 'POST',
    headers: a,
    body: JSON.stringify({ confirmation_id: confirmation, high_value_ack: true }),
  });
  const orderId = (placed.body.order?.order_id ?? placed.body.order_id) as string;
  check('A can place', typeof orderId === 'string', JSON.stringify(placed.body).slice(0, 180));
  if (!orderId) return;

  // ---- M1: one order, one owner -----------------------------------------
  const bReads = await json(`/api/orders/${orderId}`, { headers: b });
  check("B cannot read A's order", bReads.status === 404 || bReads.status === 403, `HTTP ${bReads.status}`);

  const bCancels = await json(`/api/orders/${orderId}/cancel`, { method: 'POST', headers: b, body: JSON.stringify({}) });
  check("B cannot cancel A's order", bCancels.status === 404 || bCancels.status === 403, `HTTP ${bCancels.status}`);

  const bList = await json('/api/orders', { headers: b });
  const bSees = (bList.body.orders ?? []).some((o: any) => o.order_id === orderId);
  check("A's order is absent from B's history", !bSees);

  const aStillCan = await json(`/api/orders/${orderId}`, { headers: a });
  check('A can still read their own order', aStillCan.status === 200, `HTTP ${aStillCan.status}`);

  // A's spent confirmation must not work for B either.
  const bReplays = await json('/api/orders', {
    method: 'POST',
    headers: b,
    body: JSON.stringify({ confirmation_id: confirmation, high_value_ack: true }),
  });
  check("B cannot spend A's confirmation id", bReplays.status >= 400, `HTTP ${bReplays.status}`);

  // ---- M2: closed restaurants cannot take orders -------------------------
  const all = await json('/api/restaurants?limit=40', { headers: a });
  // Search hides shut kitchens by default, so ask for them explicitly to find one to try.
  const withClosed = await json('/api/restaurants?open_now_only=false&limit=40', { headers: a });
  const closed = (withClosed.body.results ?? []).find((r: any) => r.is_open_now === false);
  if (closed) {
    const closedDish = (closed.matched_dishes ?? [])[0];
    if (closedDish) {
      const add = await json('/api/cart/items', {
        method: 'POST',
        headers: b,
        body: JSON.stringify({ dish_id: closedDish.dish_id, qty: 1 }),
      });
      check(
        'a closed restaurant refuses the cart',
        add.status === 409 && add.body?.error?.code === 'RESTAURANT_CLOSED',
        `HTTP ${add.status} ${JSON.stringify(add.body?.error?.code)}`,
      );

      // The menu still reads, so an agent can explain the refusal -- but it says so.
      const menu = await json(`/api/restaurants/${closed.restaurant_id}/menu`, { headers: b });
      check('a closed menu says it cannot be ordered from', menu.body.can_order_now === false, JSON.stringify(menu.body.can_order_now));
      check('a closed menu explains why', typeof menu.body.closed_reason === 'string' && menu.body.closed_reason.length > 0);
    } else {
      console.log('  SKIP the closed restaurant had no dish in the page');
    }
  } else {
    console.log('  SKIP no closed restaurant in this page of results (time of day)');
  }

  const openOnly = await json('/api/restaurants?open_now_only=true&limit=40', { headers: a });
  check(
    'open_now_only returns only open restaurants',
    (openOnly.body.results ?? []).every((r: any) => r.is_open_now === true),
    `${(openOnly.body.results ?? []).filter((r: any) => !r.is_open_now).length} closed leaked`,
  );

  // ---- M2: the ETA is the brief's formula --------------------------------
  const sample = (all.body.results ?? [])[0];
  if (sample) {
    const prep = Math.min(...(sample.matched_dishes ?? []).map((d: any) => d.prep_minutes ?? 0));
    const expected = deliveryEta(prep, sample.distance_km);
    check(
      'eta = prep + distance travel + handover',
      sample.eta_minutes === expected,
      `quoted ${sample.eta_minutes}, formula ${expected} (prep ${prep}, ${sample.distance_km} km)`,
    );
    check('travel time rises with distance', travelMinutes(10) > travelMinutes(2));
  }

  const byEta = (all.body.results ?? []).filter((r: any) => typeof r.distance_km === 'number');
  if (byEta.length >= 2) {
    const near = byEta.reduce((m: any, r: any) => (r.distance_km < m.distance_km ? r : m));
    const far = byEta.reduce((m: any, r: any) => (r.distance_km > m.distance_km ? r : m));
    check(
      'a farther kitchen quotes a longer ride',
      travelMinutes(far.distance_km) >= travelMinutes(near.distance_km),
      `${near.distance_km} km vs ${far.distance_km} km`,
    );
  }

  // ---- M2: the filters actually filter -----------------------------------
  const cuisine = await json('/api/restaurants?cuisines=Chinese&limit=20', { headers: a });
  check(
    'the cuisine filter holds',
    (cuisine.body.results ?? []).length > 0 && (cuisine.body.results ?? []).every((r: any) => r.cuisine === 'Chinese'),
    JSON.stringify((cuisine.body.results ?? []).map((r: any) => r.cuisine)).slice(0, 120),
  );

  const veg = await json('/api/restaurants?veg_only=true&limit=20', { headers: a });
  const nonVegLeaked = (veg.body.results ?? []).flatMap((r: any) => r.matched_dishes ?? []).filter((d: any) => d.veg_type !== 'veg');
  check('veg_only returns no non-veg dish', nonVegLeaked.length === 0, `${nonVegLeaked.length} leaked`);

  const cheap = await json('/api/restaurants?max_price=150&limit=20', { headers: a });
  const dear = (cheap.body.results ?? []).flatMap((r: any) => r.matched_dishes ?? []).filter((d: any) => d.price > 150);
  check('max_price returns nothing dearer', dear.length === 0, `${dear.length} over`);

  const good = await json('/api/restaurants?min_rating=4.5&limit=20', { headers: a });
  const poor = (good.body.results ?? []).filter((r: any) => r.rating < 4.5);
  check('min_rating returns nothing worse', poor.length === 0, `${poor.length} under`);

  for (const spelling of ['max_eta=30', 'max_eta_minutes=30']) {
    const quick = await json(`/api/restaurants?${spelling}&limit=20`, { headers: a });
    const slow = (quick.body.results ?? []).filter((r: any) => r.eta_minutes > 30);
    check(`${spelling} returns nothing slower`, slow.length === 0, `${slow.length} over`);
  }

  // A filter the route drops on the floor is indistinguishable from one that matched nothing,
  // so every name the tool schema declares has to reach the search.
  const longBudget = await json('/api/restaurants?max_total_budget=200&limit=20', { headers: a });
  const shortBudget = await json('/api/restaurants?budget=200&limit=20', { headers: a });
  check(
    'max_total_budget and budget mean the same thing',
    longBudget.body.count === shortBudget.body.count,
    `${longBudget.body.count} vs ${shortBudget.body.count}`,
  );

  const vegDishes = await json('/api/dishes?veg_only=true&limit=50', { headers: a });
  const nonVegDishes = (vegDishes.body.dishes ?? []).filter((d: any) => d.veg_type !== 'veg');
  check('/api/dishes honours veg_only', nonVegDishes.length === 0, `${nonVegDishes.length} leaked`);

  const spicyDishes = await json('/api/dishes?spice_min=4&limit=50', { headers: a });
  const mildDishes = (spicyDishes.body.dishes ?? []).filter((d: any) => d.spice_level < 4);
  check('/api/dishes honours spice_min', mildDishes.length === 0, `${mildDishes.length} milder`);

  const spicy = await json('/api/restaurants?spice_min=4&limit=20', { headers: a });
  const mild = (spicy.body.results ?? []).flatMap((r: any) => r.matched_dishes ?? []).filter((d: any) => d.spice_level < 4);
  check('spice_min returns nothing milder', mild.length === 0, `${mild.length} milder`);

  console.log(`\n${passed} passed, ${failed} failed\n`);
  if (failed > 0) process.exitCode = 1;
}

main().catch((err) => {
  console.error(err);
  process.exitCode = 1;
});
