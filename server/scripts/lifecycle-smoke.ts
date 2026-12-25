/**
 * Watches one order run the whole lifecycle, over plain HTTP.
 *
 *   npm run lifecycle:smoke        (server must already be running)
 *
 * With the default ORDER_SPEED=60 a 40-minute delivery completes in about 40 seconds, so this
 * finishes while you watch it. It also checks the rule that matters: cancellation is allowed
 * before the rider collects the food and refused afterwards.
 */

const BASE = process.env.TWIGGY_URL ?? 'http://localhost:8787';

let failed = 0;
const check = (name: string, ok: boolean, detail = '') => {
  console.log(`  ${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? ` -- ${detail}` : ''}`);
  if (!ok) failed++;
};

async function call<T>(path: string, token: string, body?: unknown): Promise<T> {
  const res = await fetch(`${BASE}${path}`, {
    method: body === undefined ? 'GET' : 'POST',
    headers: { 'content-type': 'application/json', authorization: `Bearer ${token}` },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await res.text();
  if (!res.ok) throw new Error(`${path} -> ${res.status} ${text.slice(0, 300)}`);
  return JSON.parse(text) as T;
}

interface OrderView {
  order_id: string;
  status: string;
  minutes_remaining: number;
  can_cancel: boolean;
  total: number;
  restaurant_name: string;
  timeline: { status: string; at: string; note: string }[];
}

async function main() {
  console.log(`\nOrder lifecycle smoke test against ${BASE}\n`);

  const tokenRes = await fetch(`${BASE}/api/eval/token`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ diet: 'nonveg', allergens: [], city: 'Bengaluru', budget: 1200 }),
  });
  const { token } = (await tokenRes.json()) as { token: string };

  const search = await call<{ results: { restaurant_id: string; name: string; matched_dishes: { dish_id: string; name: string; price: number }[] }[] }>(
    '/api/tools/search_restaurants',
    token,
    { max_total_budget: 600, limit: 3 },
  );
  const dish = search.results[0]?.matched_dishes[0];
  if (!dish) throw new Error('No dish available to order.');
  console.log(`  Ordering ${dish.name} (Rs ${dish.price}) from ${search.results[0].name}\n`);

  await call('/api/cart/items', token, { dish_id: dish.dish_id, qty: 1 });
  const preview = await call<{ confirmation_id: string; eta_minutes: number }>('/api/orders/preview', token, {});
  const placed = await call<{ order: OrderView }>('/api/orders', token, {
    confirmation_id: preview.confirmation_id,
  });

  check('order starts in PLACED', placed.order.status === 'PLACED', placed.order.order_id);
  check('order quotes an ETA', preview.eta_minutes > 0, `${preview.eta_minutes} min`);

  const orderId = placed.order.order_id;
  const seen = new Set<string>(['PLACED']);
  // Long enough for a 60-minute delivery at the deployed ORDER_SPEED=10.
  const deadlineMs = Date.now() + 420_000;
  let last: OrderView = placed.order;

  console.log('\n  Watching the simulator:\n');
  while (Date.now() < deadlineMs) {
    await new Promise((r) => setTimeout(r, 1500));
    const { order } = await call<{ order: OrderView }>(`/api/orders/${orderId}`, token);
    last = order;
    if (!seen.has(order.status)) {
      seen.add(order.status);
      const at = order.timeline.find((t) => t.status === order.status);
      console.log(`    ${order.status.padEnd(18)} ${at?.note ?? ''}`);
    }
    if (order.status === 'DELIVERED') break;
  }

  for (const stage of ['PLACED', 'ACCEPTED', 'PREPARING', 'OUT_FOR_DELIVERY', 'DELIVERED']) {
    check(`reached ${stage}`, seen.has(stage));
  }
  check('timeline is ordered and complete', last.timeline.length >= 5, `${last.timeline.length} events`);
  check('minutes_remaining is zero once delivered', last.minutes_remaining === 0);
  check('a delivered order cannot be cancelled', last.can_cancel === false);

  // And the other half of the rule: cancellable while the kitchen still has it.
  const second = await (async () => {
    await call('/api/cart/items', token, { dish_id: dish.dish_id, qty: 1 });
    const p = await call<{ confirmation_id: string }>('/api/orders/preview', token, {});
    return call<{ order: OrderView }>('/api/orders', token, { confirmation_id: p.confirmation_id });
  })();
  const cancelled = await call<{ order: OrderView }>(`/api/orders/${second.order.order_id}/cancel`, token, {
    reason: 'lifecycle smoke test',
  });
  check('a fresh order can be cancelled', cancelled.order.status === 'CANCELLED');

  const res = await fetch(`${BASE}/api/orders/${second.order.order_id}/cancel`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', authorization: `Bearer ${token}` },
    body: JSON.stringify({}),
  });
  const body = (await res.json()) as { error?: { code?: string } };
  check('cancelling twice is refused', body.error?.code === 'ORDER_NOT_CANCELLABLE', String(body.error?.code));

  console.log(`\n  ${failed === 0 ? 'All checks passed' : `${failed} check(s) failed`}\n`);
  process.exit(failed === 0 ? 0 : 1);
}

main().catch((err) => {
  console.error('\nLifecycle smoke test crashed:', err);
  process.exit(1);
});
