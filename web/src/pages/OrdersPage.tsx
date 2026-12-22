import type { Order } from '../types';
import { OrderTracker } from '../components/OrderTracker';
import { Page, SectionTitle } from '../components/Layout';

const DONE: Order['status'][] = ['DELIVERED', 'CANCELLED'];

function PastRow({ order }: { order: Order }) {
  const placed = new Date(order.placed_at);
  const when = placed.toLocaleDateString(undefined, { day: 'numeric', month: 'short' });
  const time = placed.toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' });

  return (
    <li className="past">
      <div className="past-top">
        <span className="rest-name">{order.restaurant_name}</span>
        <span className={order.status === 'CANCELLED' ? 'pill pill--shut' : 'pill pill--done'}>
          {order.status === 'CANCELLED' ? 'Cancelled' : 'Delivered'}
        </span>
      </div>
      <div className="rest-meta">
        {when}, {time} - {order.items.reduce((s, i) => s + i.qty, 0)} item(s) - Rs {order.total}
      </div>
      <div className="past-items">{order.items.map((i) => `${i.qty}x ${i.name}`).join(', ')}</div>
    </li>
  );
}

/**
 * Orders: whatever is in flight, tracked live, and everything before it.
 *
 * The tracker here is the same component the chat shows, fed by the same SSE subscription, so the
 * two surfaces never disagree about where an order has got to.
 */
export function OrdersPage({ orders, onCancel }: { orders: Order[]; onCancel: (id: string) => void }) {
  const live = orders.filter((o) => !DONE.includes(o.status));
  const past = orders.filter((o) => DONE.includes(o.status));

  if (orders.length === 0) {
    return (
      <Page>
        <div className="empty">
          <h2>No orders yet</h2>
          <p>Ask Genie for something, or browse the restaurants near you. Orders show up here with live tracking.</p>
        </div>
      </Page>
    );
  }

  return (
    <Page>
      {live.length > 0 && (
        <>
          <SectionTitle>On its way</SectionTitle>
          {live.map((o) => (
            <OrderTracker key={o.order_id} order={o} onCancel={onCancel} />
          ))}
        </>
      )}

      {past.length > 0 && (
        <>
          <SectionTitle aside={<span className="section-aside">{past.length}</span>}>Earlier</SectionTitle>
          <ul className="past-list">
            {past.map((o) => (
              <PastRow key={o.order_id} order={o} />
            ))}
          </ul>
        </>
      )}
    </Page>
  );
}
