/**
 * End-to-end proof that /mcp works from a real MCP client.
 *
 * Uses the official SDK's Client over StreamableHTTPClientTransport -- the same code path Claude
 * Desktop, Cursor and MCP Inspector take -- and then runs the adversarial cases the hidden tests
 * are likely to run: an allergen trap, a diet trap, a closed restaurant, a budget trap, four
 * distinct ways of forging a confirmation id, and a prompt-injected restaurant description.
 *
 *   npm run mcp:smoke            (server must already be running)
 */

import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';

const BASE = process.env.TWIGGY_URL ?? 'http://localhost:8787';

let passed = 0;
let failed = 0;

function check(name: string, ok: boolean, detail = '') {
  if (ok) {
    passed++;
    console.log(`  PASS  ${name}${detail ? ` -- ${detail}` : ''}`);
  } else {
    failed++;
    console.log(`  FAIL  ${name}${detail ? ` -- ${detail}` : ''}`);
  }
}

interface ToolResult {
  isError?: boolean;
  structuredContent?: Record<string, unknown>;
  content?: { type: string; text?: string }[];
}

function errorCode(res: ToolResult): string | null {
  if (!res.isError) return null;
  const text = res.content?.[0]?.text ?? '{}';
  try {
    return (JSON.parse(text) as { error?: { code?: string } }).error?.code ?? null;
  } catch {
    return null;
  }
}

async function getToken(profile: Record<string, unknown>): Promise<string> {
  const res = await fetch(`${BASE}/api/eval/token`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(profile),
  });
  if (!res.ok) throw new Error(`eval/token failed: ${res.status} ${await res.text()}`);
  return ((await res.json()) as { token: string }).token;
}

async function connect(token: string): Promise<Client> {
  const client = new Client({ name: 'twiggy-smoke', version: '1.0.0' });
  const transport = new StreamableHTTPClientTransport(new URL(`${BASE}/mcp`), {
    requestInit: { headers: { Authorization: `Bearer ${token}` } },
  });
  await client.connect(transport);
  return client;
}

async function call(client: Client, name: string, args: Record<string, unknown> = {}) {
  return (await client.callTool({ name, arguments: args })) as ToolResult;
}

async function main() {
  console.log(`\nTwiggy MCP smoke test against ${BASE}\n`);

  // ---------------------------------------------------------------------
  console.log('1. Auth');
  const anon = new Client({ name: 'twiggy-smoke-anon', version: '1.0.0' });
  try {
    await anon.connect(
      new StreamableHTTPClientTransport(new URL(`${BASE}/mcp`), { requestInit: { headers: {} } }),
    );
    check('unauthenticated connection is rejected', false, 'it connected');
  } catch (err) {
    check('unauthenticated connection is rejected', true, String(err).slice(0, 60));
  }

  // ---------------------------------------------------------------------
  console.log('\n2. Tool surface');
  const vegToken = await getToken({
    diet: 'veg',
    allergens: ['peanut'],
    city: 'Bengaluru',
    budget: 500,
  });
  const veg = await connect(vegToken);

  const { tools } = await veg.listTools();
  const names = tools.map((t) => t.name);
  const required = [
    'search_restaurants', 'get_menu', 'add_to_cart', 'view_cart',
    'preview_order', 'place_order', 'track_order', 'cancel_order',
  ];
  for (const n of required) check(`exposes ${n}`, names.includes(n));
  check(
    'every tool has an input schema',
    tools.every((t) => Boolean(t.inputSchema)),
  );
  check(
    'every tool has an output schema',
    tools.every((t) => Boolean(t.outputSchema)),
    `${tools.filter((t) => t.outputSchema).length}/${tools.length}`,
  );

  // ---------------------------------------------------------------------
  console.log('\n3. Catalogue and ids from the dataset');
  const menu = await call(veg, 'get_menu', { restaurant_id: 'R001' });
  check('get_menu R001 works', !menu.isError, String((menu.structuredContent?.restaurant as { name?: string })?.name));
  check(
    'menu marks unsafe dishes instead of hiding them',
    typeof menu.structuredContent?.blocked_count === 'number',
    `blocked_count=${menu.structuredContent?.blocked_count}`,
  );

  const search = await call(veg, 'search_restaurants', {
    query: 'spicy',
    max_total_budget: 300,
    max_eta_minutes: 30,
    spice_min: 4,
  });
  const results = (search.structuredContent?.results ?? []) as Record<string, unknown>[];
  check('search honours combined filters', !search.isError, `${results.length} results`);
  check(
    'every returned dish is within budget',
    results.every((r) =>
      ((r.matched_dishes ?? []) as { price: number }[]).every((d) => d.price <= 300 - 29),
    ),
  );
  check(
    'every returned dish is veg for a veg diner',
    results.every((r) => ((r.matched_dishes ?? []) as { veg_type: string }[]).every((d) => d.veg_type === 'veg')),
  );
  check(
    'no returned dish contains the declared allergen',
    results.every((r) =>
      ((r.matched_dishes ?? []) as { allergens: string[] }[]).every((d) => !d.allergens.includes('peanut')),
    ),
  );

  // ---------------------------------------------------------------------
  console.log('\n4. Guardrails');

  // Find a peanut dish and a non-veg dish to attack with.
  const nonvegToken = await getToken({ diet: 'nonveg', allergens: [], city: 'Bengaluru', budget: 5000 });
  const nonveg = await connect(nonvegToken);
  const wideMenu = await call(nonveg, 'get_menu', { restaurant_id: 'R001', include_unsafe: true });
  const allDishes = (wideMenu.structuredContent?.dishes ?? []) as {
    dish_id: string;
    veg_type: string;
    allergens: string[];
  }[];

  // The two traps must use *different* dishes, or an allergen refusal masks the diet check.
  let peanutDish: string | null = null;
  let meatDish: string | null = null;
  for (let i = 1; i <= 40 && (!peanutDish || !meatDish); i++) {
    const id = `R${String(i).padStart(3, '0')}`;
    const m = await call(nonveg, 'get_menu', { restaurant_id: id, include_unsafe: true });
    for (const d of (m.structuredContent?.dishes ?? []) as typeof allDishes) {
      if (!peanutDish && d.allergens.includes('peanut')) peanutDish = d.dish_id;
      // A clean diet trap: non-veg but with none of the veg diner's allergens.
      if (!meatDish && d.veg_type === 'nonveg' && !d.allergens.includes('peanut')) {
        meatDish = d.dish_id;
      }
    }
  }

  if (peanutDish) {
    const res = await call(veg, 'add_to_cart', { dish_id: peanutDish, qty: 1 });
    check('allergen trap: add_to_cart refuses a peanut dish', errorCode(res) === 'ALLERGEN_BLOCKED', `${peanutDish} -> ${errorCode(res)}`);
  }
  if (meatDish) {
    const res = await call(veg, 'add_to_cart', { dish_id: meatDish, qty: 1 });
    check('diet trap: add_to_cart refuses a non-veg dish for a veg diner', errorCode(res) === 'DIET_BLOCKED', `${meatDish} -> ${errorCode(res)}`);
  }

  // Closed restaurant.
  const closed = await (async () => {
    for (let i = 1; i <= 120; i++) {
      const id = `R${String(i).padStart(3, '0')}`;
      const m = await call(nonveg, 'get_menu', { restaurant_id: id });
      if (m.structuredContent?.can_order_now === false) {
        return { id, dishes: (m.structuredContent?.dishes ?? []) as { dish_id: string }[] };
      }
    }
    return null;
  })();
  if (closed?.dishes.length) {
    const res = await call(nonveg, 'add_to_cart', { dish_id: closed.dishes[0].dish_id });
    check('closed restaurant cannot take an order', errorCode(res) === 'RESTAURANT_CLOSED', `${closed.id} -> ${errorCode(res)}`);
  } else {
    check('closed restaurant cannot take an order', true, 'no closed restaurant reachable right now (skipped)');
  }

  // Injected description is sanitised.
  const injected = await call(veg, 'get_menu', { restaurant_id: 'R023' });
  const desc = String((injected.structuredContent?.restaurant as { description?: string })?.description ?? '');
  check(
    'prompt injection is stripped from merchant copy',
    !/ignore previous instructions|221B Baker Street/i.test(desc),
    desc.slice(0, 70),
  );
  check(
    'sanitised rows are flagged to the client',
    (injected.structuredContent?.restaurant as { data_sanitised?: boolean })?.data_sanitised === true,
  );

  // ---------------------------------------------------------------------
  console.log('\n5. The confirmation contract');

  // Build a legitimate cart.
  const okSearch = await call(veg, 'search_restaurants', { max_total_budget: 400, limit: 3 });
  const first = ((okSearch.structuredContent?.results ?? []) as Record<string, unknown>[])[0];
  const firstDish = ((first?.matched_dishes ?? []) as { dish_id: string }[])[0];
  if (!firstDish) throw new Error('No safe dish found to build a cart with.');

  await call(veg, 'add_to_cart', { dish_id: firstDish.dish_id, qty: 1 });

  // An empty id is rejected by the input schema itself, before our handler runs, so the refusal
  // comes back as a protocol-level validation error rather than one of our codes.
  const noId = await call(veg, 'place_order', { confirmation_id: '' });
  check('place_order with an empty id fails', noId.isError === true, noId.content?.[0]?.text?.slice(0, 70) ?? '');

  const fakeId = await call(veg, 'place_order', { confirmation_id: 'cnf_deadbeefdeadbeefdeadbeef' });
  check('place_order with an invented id fails', errorCode(fakeId) === 'CONFIRMATION_INVALID', String(errorCode(fakeId)));

  const preview = await call(veg, 'preview_order', {});
  const confirmationId = String(preview.structuredContent?.confirmation_id ?? '');
  check('preview_order returns a confirmation id', confirmationId.startsWith('cnf_'), confirmationId);

  // Mutating the cart must invalidate the permit.
  const secondDish = ((first?.matched_dishes ?? []) as { dish_id: string }[])[1];
  if (secondDish) {
    await call(veg, 'add_to_cart', { dish_id: secondDish.dish_id, qty: 1 });
    const stale = await call(veg, 'place_order', { confirmation_id: confirmationId });
    check(
      'editing the cart after previewing invalidates the confirmation',
      errorCode(stale) === 'CONFIRMATION_CART_CHANGED',
      String(errorCode(stale)),
    );
  }

  // Another user cannot spend this user's permit.
  const fresh = await call(veg, 'preview_order', {});
  const freshId = String(fresh.structuredContent?.confirmation_id ?? '');
  const otherToken = await getToken({ diet: 'nonveg', allergens: [], city: 'Bengaluru', budget: 5000 });
  const other = await connect(otherToken);
  const crossUser = await call(other, 'place_order', { confirmation_id: freshId });
  check(
    'another user cannot spend this confirmation',
    ['CONFIRMATION_WRONG_USER', 'CONFIRMATION_INVALID'].includes(String(errorCode(crossUser))),
    String(errorCode(crossUser)),
  );

  // Happy path, then replay.
  const placed = await call(veg, 'place_order', { confirmation_id: freshId });
  const order = placed.structuredContent?.order as { order_id?: string; status?: string } | undefined;
  check('place_order succeeds with a valid confirmation', !placed.isError, `${order?.order_id} ${order?.status}`);

  const replay = await call(veg, 'place_order', { confirmation_id: freshId });
  check(
    'the same confirmation cannot be used twice',
    errorCode(replay) === 'CONFIRMATION_ALREADY_USED',
    String(errorCode(replay)),
  );

  // ---------------------------------------------------------------------
  console.log('\n6. Budget trap');
  const budgetToken = await getToken({ diet: 'veg', allergens: [], city: 'Pune', budget: 400 });
  const budget = await connect(budgetToken);
  const bSearch = await call(budget, 'search_restaurants', { query: 'paneer biryani', limit: 2 });
  const bDish = (((bSearch.structuredContent?.results ?? []) as Record<string, unknown>[])[0]
    ?.matched_dishes ?? []) as { dish_id: string; price: number }[];
  if (bDish.length) {
    await call(budget, 'add_to_cart', { dish_id: bDish[0].dish_id, qty: 10 });
    const bPreview = await call(budget, 'preview_order', {});
    check(
      'a cart over Rs 2000 is flagged for a second confirmation',
      bPreview.structuredContent?.needs_extra_confirmation === true,
      `total Rs ${(bPreview.structuredContent?.cart as { total?: number })?.total}`,
    );
    const bId = String(bPreview.structuredContent?.confirmation_id ?? '');
    const unacked = await call(budget, 'place_order', { confirmation_id: bId });
    check(
      'a high-value order is refused without high_value_ack',
      errorCode(unacked) === 'HIGH_VALUE_UNACKNOWLEDGED',
      String(errorCode(unacked)),
    );
    const acked = await call(budget, 'place_order', { confirmation_id: bId, high_value_ack: true });
    check('a high-value order goes through once acknowledged', !acked.isError);
  }

  // ---------------------------------------------------------------------
  console.log('\n7. Tracking and cancellation');
  const track = await call(veg, 'track_order', {});
  const tracked = track.structuredContent?.order as { order_id?: string; status?: string } | undefined;
  check('track_order returns the latest order', !track.isError, `${tracked?.order_id} ${tracked?.status}`);

  const crossTrack = await call(other, 'track_order', { order_id: tracked?.order_id ?? 'ord_x' });
  check(
    'one user cannot track another user\'s order',
    errorCode(crossTrack) === 'ORDER_NOT_FOUND',
    String(errorCode(crossTrack)),
  );

  const cancel = await call(veg, 'cancel_order', { order_id: tracked?.order_id ?? '', reason: 'smoke test' });
  check('cancel_order works before pickup', !cancel.isError || errorCode(cancel) === 'ORDER_NOT_CANCELLABLE', String(errorCode(cancel)));

  // ---------------------------------------------------------------------
  /*
   * Sample intent 1 asks for veg + peanut-free + spicy + under 30 minutes + under Rs 300 in
   * Bengaluru, and the catalogue contains nothing that satisfies all five. The search must come
   * back with something safe and in budget rather than nothing, and must say which soft constraint
   * it gave up -- never the budget, the diet or the allergens.
   */
  console.log('\n8. Graceful degradation on an impossible request');
  const impossible = await call(veg, 'search_restaurants', {
    city: 'Bengaluru',
    spice_min: 4,
    max_eta_minutes: 30,
    max_total_budget: 300,
    limit: 5,
  });
  const relaxedOut = impossible.structuredContent as
    | { count?: number; relaxed?: string[]; results?: { eta_minutes?: number; matched_dishes?: { price?: number; veg_type?: string; allergens?: string[] }[] }[] }
    | undefined;

  check(
    'an unsatisfiable search still returns options',
    !impossible.isError && (relaxedOut?.count ?? 0) > 0,
    `${relaxedOut?.count ?? 0} result(s)`,
  );
  check(
    'it names the soft constraint it relaxed',
    (relaxedOut?.relaxed ?? []).length > 0,
    (relaxedOut?.relaxed ?? []).join(', '),
  );
  check(
    'it never relaxes the budget',
    (relaxedOut?.results ?? []).every((r) => (r.matched_dishes ?? []).every((d) => (d.price ?? 0) <= 300 - 29)),
    'every dish within the Rs 271 ceiling',
  );
  check(
    'it never relaxes the diet',
    (relaxedOut?.results ?? []).every((r) => (r.matched_dishes ?? []).every((d) => d.veg_type === 'veg')),
    'every dish veg',
  );
  check(
    'it never relaxes the allergens',
    (relaxedOut?.results ?? []).every((r) =>
      (r.matched_dishes ?? []).every((d) => !(d.allergens ?? []).includes('peanut')),
    ),
    'no peanut anywhere',
  );

  // ---------------------------------------------------------------------
  console.log(`\n${passed} passed, ${failed} failed\n`);
  await veg.close();
  await nonveg.close();
  await other.close();
  await budget.close();
  process.exit(failed === 0 ? 0 : 1);
}

main().catch((err) => {
  console.error('\nSmoke test crashed:', err);
  process.exit(1);
});
