/**
 * Group orders, end to end over real HTTP (bonus feature).
 *
 * The point of these checks is not that a friend can add a dish -- it is that holding the link
 * grants that and nothing else, and that the owner's allergens still bind someone who never saw
 * their profile.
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

async function json(path: string, init?: RequestInit) {
  const res = await fetch(`${BASE}${path}`, {
    ...init,
    headers: { 'content-type': 'application/json', ...(init?.headers ?? {}) },
  });
  return { status: res.status, body: (await res.json().catch(() => ({}))) as Record<string, any> };
}

async function main() {
  console.log('\nGroup orders\n');

  // A peanut-allergic vegetarian host.
  const tok = await json('/api/eval/token', {
    method: 'POST',
    body: JSON.stringify({ diet: 'veg', allergens: ['peanut'], city: 'Bengaluru', budget: 1500 }),
  });
  const auth = { authorization: `Bearer ${tok.body.token}` };

  // The host puts something in the cart, which fixes the restaurant.
  const search = await json('/api/dishes?veg_only=true&limit=1', { headers: auth });
  const seed = search.body.dishes?.[0] ?? search.body.results?.[0];
  check('a dish to seed the cart', Boolean(seed?.dish_id), JSON.stringify(search.body).slice(0, 120));
  if (!seed) return;

  await json('/api/cart/items', {
    method: 'POST',
    headers: auth,
    body: JSON.stringify({ dish_id: seed.dish_id, qty: 1 }),
  });

  // ---- sharing -----------------------------------------------------------
  const shared = await json('/api/cart/share', { method: 'POST', headers: auth });
  const code = shared.body.share_code as string;
  check('the host can share the cart', typeof code === 'string' && code.length === 32, JSON.stringify(shared.body).slice(0, 160));
  check('the share url points at a join page', String(shared.body.share_url ?? '').includes(`/join/${code}`));
  if (!code) return;

  // ---- what the link reveals ---------------------------------------------
  const view = await json(`/api/group/${code}`);
  check('a friend can read the cart without an account', view.status === 200);
  check('they see the host by name', typeof view.body.host === 'string' && view.body.host.length > 0);
  check('they get a menu to order from', Array.isArray(view.body.menu) && view.body.menu.length > 0);

  const leaked = JSON.stringify(view.body);
  check('the host email is not exposed', !/@/.test(leaked), leaked.slice(0, 120));
  check('the host address is not exposed', !/deliver_to|address/i.test(leaked));

  // ---- what the link permits ---------------------------------------------
  const safe = (view.body.menu as any[]).find(
    (d) => d.veg_type === 'veg' && !d.allergens.includes('peanut') && d.dish_id !== seed.dish_id,
  );
  check('the menu offers something safe for the host', Boolean(safe));
  if (safe) {
    const added = await json(`/api/group/${code}/items`, {
      method: 'POST',
      body: JSON.stringify({ name: 'Asha', dish_id: safe.dish_id, qty: 2 }),
    });
    check('a friend can add a safe dish', added.status === 200, JSON.stringify(added.body).slice(0, 160));
    const line = (added.body.cart?.items ?? []).find((i: any) => i.dish_id === safe.dish_id);
    check('the dish is attributed to them', line?.added_by === 'Asha', JSON.stringify(line));
    check('the host own items stay unattributed', (added.body.cart?.items ?? []).some((i: any) => i.dish_id === seed.dish_id && i.added_by === null));
  }

  const unnamed = await json(`/api/group/${code}/items`, {
    method: 'POST',
    body: JSON.stringify({ dish_id: safe?.dish_id ?? seed.dish_id, qty: 1 }),
  });
  check('an addition without a name is refused', unnamed.status === 400, String(unnamed.status));

  // ---- what the link must NOT permit -------------------------------------
  const peanut = (view.body.menu as any[]).find((d) => d.allergens.includes('peanut'));
  if (peanut) {
    const blocked = await json(`/api/group/${code}/items`, {
      method: 'POST',
      body: JSON.stringify({ name: 'Rohit', dish_id: peanut.dish_id, qty: 1 }),
    });
    check(
      "a friend cannot add the host's allergen",
      blocked.status === 422 && blocked.body.error?.code === 'ALLERGEN_BLOCKED',
      JSON.stringify(blocked.body).slice(0, 140),
    );
  } else {
    console.log('  SKIP no peanut dish on this menu to try');
  }

  const nonveg = (view.body.menu as any[]).find((d) => d.veg_type === 'nonveg');
  if (nonveg) {
    const blocked = await json(`/api/group/${code}/items`, {
      method: 'POST',
      body: JSON.stringify({ name: 'Rohit', dish_id: nonveg.dish_id, qty: 1 }),
    });
    check(
      "a friend cannot break the host's diet",
      blocked.status === 422 && blocked.body.error?.code === 'DIET_BLOCKED',
      JSON.stringify(blocked.body).slice(0, 140),
    );
  } else {
    console.log('  SKIP no non-veg dish on this menu to try');
  }

  // The code is not a session: it cannot reach anything else on the account.
  const asBearer = await json('/api/cart', { headers: { authorization: `Bearer ${code}` } });
  check('the share code is not usable as a bearer token', asBearer.status === 401, String(asBearer.status));

  const preview = await json(`/api/group/${code}/preview`, { method: 'POST', body: JSON.stringify({}) });
  check('there is no group endpoint to preview an order', preview.status === 404, String(preview.status));

  const place = await json(`/api/group/${code}/place`, { method: 'POST', body: JSON.stringify({}) });
  check('there is no group endpoint to place an order', place.status === 404, String(place.status));

  const guessed = await json(`/api/group/${'0'.repeat(32)}`);
  check('a guessed code is rejected', guessed.status === 404, String(guessed.status));

  const malformed = await json('/api/group/not-a-code');
  check('a malformed code is rejected', malformed.status === 404, String(malformed.status));

  // ---- the link dies with the order ---------------------------------------
  const prev = await json('/api/orders/preview', { method: 'POST', headers: auth, body: JSON.stringify({}) });
  const cid = prev.body.confirmation_id;
  if (cid) {
    const placed = await json('/api/orders', {
      method: 'POST',
      headers: auth,
      body: JSON.stringify({ confirmation_id: cid, high_value_ack: true }),
    });
    check('the host can place the group order', placed.status === 200, JSON.stringify(placed.body).slice(0, 140));
    const after = await json(`/api/group/${code}`);
    check('the link stops working once ordered', after.status === 404, String(after.status));
  } else {
    check('a preview was available to place', false, JSON.stringify(prev.body).slice(0, 160));
  }

  console.log(`\n${passed} passed, ${failed} failed\n`);
  process.exit(failed > 0 ? 1 : 0);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
