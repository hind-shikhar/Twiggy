import { Fragment } from 'react';
import type { Order, OrderStatus } from '../types';

const STOPS: { status: OrderStatus; label: string }[] = [
  { status: 'PLACED', label: 'Placed' },
  { status: 'ACCEPTED', label: 'Accepted' },
  { status: 'PREPARING', label: 'Cooking' },
  { status: 'OUT_FOR_DELIVERY', label: 'On the way' },
  { status: 'DELIVERED', label: 'Delivered' },
];

/**
 * Live order tracking (brief G3). Status arrives over SSE from the simulator, so this rail moves
 * on its own without the diner asking.
 */
export function OrderTracker({ order, onCancel }: { order: Order; onCancel: (id: string) => void }) {
  const cancelled = order.status === 'CANCELLED';
  const index = cancelled ? -1 : STOPS.findIndex((s) => s.status === order.status);
  const delivered = order.status === 'DELIVERED';

  return (
    <div className="card">
      <div className="card-head">
        <div className="card-label">{cancelled ? 'Cancelled' : delivered ? 'Delivered' : 'On its way'}</div>
        <div className="card-title">{order.restaurant_name}</div>
        <div className="card-meta">
          {order.order_id} - Rs {order.total} - {order.items.reduce((s, i) => s + i.qty, 0)} item(s)
        </div>
      </div>

      <div className="tracker">
        {!cancelled && !delivered && (
          <>
            <div className="eta-big">{order.minutes_remaining} min</div>
            <div className="card-meta">
              {order.timeline[order.timeline.length - 1]?.note ?? 'Waiting for the restaurant.'}
            </div>
          </>
        )}
        {delivered && <div className="card-meta">Delivered to {order.address_line}. Enjoy.</div>}
        {cancelled && <div className="card-meta">This order was cancelled. Nothing was charged.</div>}

        {!cancelled && (
          <>
            <div className="rail" aria-hidden>
              {STOPS.map((s, i) => (
                <Fragment key={s.status}>
                  <span className={`stop ${i < index ? 'done' : ''} ${i === index ? 'active' : ''}`} />
                  {i < STOPS.length - 1 && <span className={`seg ${i < index ? 'done' : ''}`} />}
                </Fragment>
              ))}
            </div>
            <div className="rail-labels">
              {STOPS.map((s) => (
                <span key={s.status}>{s.label}</span>
              ))}
            </div>
          </>
        )}
      </div>

      {order.can_cancel && (
        <div className="actions">
          <button className="btn-ghost" style={{ flex: 1 }} onClick={() => onCancel(order.order_id)}>
            Cancel this order
          </button>
        </div>
      )}
    </div>
  );
}
