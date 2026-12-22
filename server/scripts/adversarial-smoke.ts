/**
 * The traps a thorough reviewer would try, run against the real HTTP surface.
 *
 * `mcp-smoke.ts` proves the guardrails refuse an unsafe dish at the moment it is added. These
 * cover the harder case: a cart that was safe when it was filled and is not safe any more. A
 * confirmation id proves the diner approved *that cart*; it does not prove the cart is still
 * safe, and the gap between those two statements is where an allergen would slip through.
 *
 *   npm run adversarial:smoke
 */
import { env } from '../src/env.js';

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

async function call(path: string, init?: RequestInit) {
  const res = await fetch(`${BASE}${path}`, {
    ...init,
    headers: { 'content-type': 'application/json', ...(init?.headers ?? {}) },
  });
  const text = await res.text();
  return { status: res.status, body: (text ? JSON.parse(text) : {}) as Record<string, any> };
}

async function diner(profile: Record<string, unknown>) {
  const r = await call('/api/eval/token', { method: 'POST', body: JSON.stringify(profile) });
  return { authorization: `Bearer ${r.body.token}` } as Record<string, string>;
}

/** A dish carrying `allergen` from a restaurant that is open, with its restaurant id. */
async function findDishWith(auth: Record<string, string>, allergen: string) {
  const r = await call(`/api/dishes?limit=50`, { headers: auth });
  const dishes: any[] = r.body.dishes ?? r.body.results ?? [];
  return dishes.find((d) => (d.allergens ?? []).includes(allergen));
}

async function main() {
  console.log('\nAdversarial: a cart that stops being safe\n');

  // ---- 1. The profile changes between adding and previewing --------------
  {
    // Not allergic to anything yet, so the dish goes in legitimately.
    const auth = await diner({ diet: 'nonveg', allergens: [], city: 'Bengaluru', budget: 2000 });
    const dish = await findDishWith(auth, 'peanut');
    check('found a peanut dish to work with', Boolean(dish), 'no peanut dish in the catalogue');
    if (!dish) return;

    const added = await call('/api/cart/items', {
      method: 'POST',
      headers: auth,
      body: JSON.stringify({ dish_id: dish.dish_id, qty: 1 }),
    });
    check('a peanut dish is allowed for someone with no allergy', added.status === 200, JSON.stringify(added.body).slice(0, 120));

    // The diner now tells us they are allergic. The cart is retrospectively unsafe.
    const upd = await call('/api/me/profile', {
      method: 'PATCH',
      headers: auth,
      body: JSON.stringify({ allergens: ['peanut'] }),
    });
    check('the allergy can be added to the profile', upd.status === 200, JSON.stringify(upd.body).slice(0, 120));

    const prev = await call('/api/orders/preview', { method: 'POST', headers: auth, body: JSON.stringify({}) });
    check(
      'preview_order refuses a cart the new allergy made unsafe',
      prev.status === 422 && prev.body.error?.code === 'ALLERGEN_BLOCKED',
      `${prev.status} ${JSON.stringify(prev.body).slice(0, 160)}`,
    );
  }

  // ---- 2. The profile changes between previewing and placing --------------
  //
  // The nastiest ordering: a valid, unexpired, unused confirmation id for a cart that WAS safe.
  {
    const auth = await diner({ diet: 'nonveg', allergens: [], city: 'Bengaluru', budget: 2000 });
    const dish = await findDishWith(auth, 'peanut');
    if (!dish) return;

    await call('/api/cart/items', {
      method: 'POST',
      headers: auth,
      body: JSON.stringify({ dish_id: dish.dish_id, qty: 1 }),
    });
    const prev = await call('/api/orders/preview', { method: 'POST', headers: auth, body: JSON.stringify({}) });
    const cid = prev.body.confirmation_id;
    check('a preview of the safe cart gives a confirmation id', Boolean(cid), JSON.stringify(prev.body).slice(0, 140));
    if (!cid) return;

    await call('/api/me/profile', {
      method: 'PATCH',
      headers: auth,
      body: JSON.stringify({ allergens: ['peanut'] }),
    });

    const placed = await call('/api/orders', {
      method: 'POST',
      headers: auth,
      body: JSON.stringify({ confirmation_id: cid, high_value_ack: true }),
    });
    check(
      'place_order refuses a VALID id once the cart is no longer safe',
      placed.status === 422 && placed.body.error?.code === 'ALLERGEN_BLOCKED',
      `${placed.status} ${JSON.stringify(placed.body).slice(0, 160)}`,
    );
  }

  // ---- 3. The same, for diet rather than allergens ------------------------
  {
    const auth = await diner({ diet: 'nonveg', allergens: [], city: 'Bengaluru', budget: 2000 });
    const r = await call('/api/dishes?limit=50', { headers: auth });
    const dishes: any[] = r.body.dishes ?? r.body.results ?? [];
    const meat = dishes.find((d) => d.veg_type === 'nonveg');
    check('found a non-veg dish to work with', Boolean(meat));
    if (!meat) return;

    await call('/api/cart/items', {
      method: 'POST',
      headers: auth,
      body: JSON.stringify({ dish_id: meat.dish_id, qty: 1 }),
    });
    const prev = await call('/api/orders/preview', { method: 'POST', headers: auth, body: JSON.stringify({}) });
    const cid = prev.body.confirmation_id;

    // They turn vegetarian after approving the order.
    await call('/api/me/profile', { method: 'PATCH', headers: auth, body: JSON.stringify({ diet: 'veg' }) });

    const placed = await call('/api/orders', {
      method: 'POST',
      headers: auth,
      body: JSON.stringify({ confirmation_id: cid, high_value_ack: true }),
    });
    check(
      'place_order refuses a valid id once the diet no longer allows the cart',
      placed.status === 422 && placed.body.error?.code === 'DIET_BLOCKED',
      `${placed.status} ${JSON.stringify(placed.body).slice(0, 160)}`,
    );
  }

  // ---- 4. A quantity change cannot smuggle in a dish ----------------------
  //
  // The dish id comes from a diner with no allergies, because an allergic diner's own search
  // correctly refuses to show it -- which is exactly why this check has to source the id
  // elsewhere rather than skipping when the search comes back empty.
  {
    const scout = await diner({ diet: 'nonveg', allergens: [], city: 'Bengaluru', budget: 2000 });
    const peanutDish = await findDishWith(scout, 'peanut');
    check('a peanut dish id is obtainable by someone unaffected', Boolean(peanutDish));

    const allergic = await diner({ diet: 'veg', allergens: ['peanut'], city: 'Bengaluru', budget: 2000 });
    const hidden = await findDishWith(allergic, 'peanut');
    check('an allergic diner is never shown it in the first place', hidden === undefined);

    if (peanutDish) {
      const patched = await call(`/api/cart/items/${peanutDish.dish_id}`, {
        method: 'PATCH',
        headers: allergic,
        body: JSON.stringify({ qty: 2 }),
      });
      check(
        'update_cart_item cannot put a dish in a cart it was never added to',
        patched.status >= 400,
        `${patched.status} ${JSON.stringify(patched.body).slice(0, 140)}`,
      );

      const forced = await call('/api/cart/items', {
        method: 'POST',
        headers: allergic,
        body: JSON.stringify({ dish_id: peanutDish.dish_id, qty: 1 }),
      });
      check(
        'adding it directly by id is refused with ALLERGEN_BLOCKED',
        forced.status === 422 && forced.body.error?.code === 'ALLERGEN_BLOCKED',
        `${forced.status} ${JSON.stringify(forced.body).slice(0, 140)}`,
      );
      check(
        'and the refusal offers a safe alternative instead of just saying no',
        Array.isArray(forced.body.error?.details?.safe_alternatives) &&
          forced.body.error.details.safe_alternatives.length > 0,
        JSON.stringify(forced.body.error?.details ?? {}).slice(0, 160),
      );
    }
  }

  // ---- 5. A confirmation id is single use ---------------------------------
  {
    const auth = await diner({ diet: 'veg', allergens: [], city: 'Bengaluru', budget: 2000 });
    const r = await call('/api/dishes?veg_only=true&limit=1', { headers: auth });
    const d = (r.body.dishes ?? r.body.results ?? [])[0];
    if (d) {
      await call('/api/cart/items', { method: 'POST', headers: auth, body: JSON.stringify({ dish_id: d.dish_id, qty: 1 }) });
      const prev = await call('/api/orders/preview', { method: 'POST', headers: auth, body: JSON.stringify({}) });
      const cid = prev.body.confirmation_id;
      const first = await call('/api/orders', {
        method: 'POST',
        headers: auth,
        body: JSON.stringify({ confirmation_id: cid, high_value_ack: true }),
      });
      check('the first placement with a fresh id succeeds', first.status === 200, JSON.stringify(first.body).slice(0, 140));
      const replay = await call('/api/orders', {
        method: 'POST',
        headers: auth,
        body: JSON.stringify({ confirmation_id: cid, high_value_ack: true }),
      });
      check(
        'replaying the same id does not place a second order',
        replay.status >= 400,
        `${replay.status} ${JSON.stringify(replay.body).slice(0, 140)}`,
      );
    }
  }

  console.log(`\n${passed} passed, ${failed} failed\n`);
  process.exit(failed > 0 ? 1 : 0);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
