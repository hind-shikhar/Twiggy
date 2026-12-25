import type { CartItem, Preview, VegType } from '../types';

export function Mark({ type }: { type: VegType }) {
  const cls = type === 'veg' ? 'mark' : type === 'egg' ? 'mark mark--egg' : 'mark mark--nonveg';
  const label = type === 'veg' ? 'Vegetarian' : type === 'egg' ? 'Contains egg' : 'Non-vegetarian';
  return <span className={cls} role="img" aria-label={label} title={label} />;
}

function Line({ item }: { item: CartItem }) {
  return (
    <div className="line">
      <span className="qty">{item.qty}x</span>
      <Mark type={item.veg_type} />
      <span className="name">
        {item.name}
        {item.spice_level >= 4 && <span style={{ color: 'var(--nonveg)' }}> spicy</span>}
      </span>
      <span className="price">Rs {item.line_total}</span>
    </div>
  );
}

/**
 * The order preview. This is where the diner's "yes" is asked for, so it carries the restaurant,
 * every line, the real total including delivery, and the ETA -- nothing summarised away.
 *
 * The orange button is the only primary action in the product, and it exists only here.
 */
export function PreviewCard({
  preview,
  onConfirm,
  onChange,
  pending,
  spent,
}: {
  preview: Preview;
  onConfirm: () => void;
  onChange: () => void;
  pending: boolean;
  spent: boolean;
}) {
  const { cart } = preview;
  return (
    <div className="card">
      <div className="card-head">
        <div className="card-label">Confirm your order</div>
        <div className="card-title">{preview.restaurant_name}</div>
        <div className="card-meta">
          Arrives in about {preview.eta_minutes} min - to {preview.deliver_to}
        </div>
      </div>

      <div className="card-body">
        {cart.items.map((i) => (
          <Line key={i.dish_id} item={i} />
        ))}
      </div>

      <div className="totals">
        <div className="row">
          <span>Item total</span>
          <span>Rs {cart.subtotal}</span>
        </div>
        <div className="row">
          <span>Delivery</span>
          <span>{cart.delivery_fee === 0 ? 'Free' : `Rs ${cart.delivery_fee}`}</span>
        </div>
        <div className="row grand">
          <span>To pay</span>
          <span>Rs {cart.total}</span>
        </div>
      </div>

      {preview.needs_extra_confirmation && preview.budget_note && (
        <div className="notice notice--warn" style={{ margin: '0 16px 12px' }}>
          <span>{preview.budget_note}</span>
        </div>
      )}

      {!spent && (
        <div className="actions">
          <button className="btn-primary" onClick={onConfirm} disabled={pending}>
            {/* Greyed while Genie is still replying. Once pressed, the buttons are removed. */}
            Yes, place it - Rs {cart.total}
          </button>
          <button className="btn-ghost" onClick={onChange} disabled={pending}>
            Change
          </button>
        </div>
      )}
    </div>
  );
}
