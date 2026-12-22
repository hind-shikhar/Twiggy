import { useEffect, useRef } from 'react';
import type { Cart } from '../types';
import { Mark } from './PreviewCard';

/**
 * The cart, as a bottom sheet.
 *
 * The bar at the foot of the chat says what is in the cart; this is what opens when it is tapped.
 * It deliberately has no "place order" button: an order is only ever placed by saying yes to a
 * priced preview, so the action here hands the conversation back to Genie rather than reaching
 * past it into the commerce API.
 */
export function CartSheet({
  cart,
  onClose,
  onAsk,
}: {
  cart: Cart;
  onClose: () => void;
  onAsk: (message: string) => void;
}) {
  const panel = useRef<HTMLDivElement>(null);

  // Escape closes, focus moves in and comes back, and the page behind does not scroll.
  useEffect(() => {
    const previous = document.activeElement as HTMLElement | null;
    panel.current?.querySelector<HTMLElement>('button')?.focus();
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKey);
    const overflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    return () => {
      window.removeEventListener('keydown', onKey);
      document.body.style.overflow = overflow;
      previous?.focus();
    };
  }, [onClose]);

  return (
    <div className="sheet-scrim" role="dialog" aria-modal="true" aria-label="Your cart">
      {/*
        * The scrim closes the sheet on a tap, but it is hidden from assistive technology: giving
        * it a label would put two controls called "Close cart" in the same dialog, and a screen
        * reader already has the X and Escape. Tapping outside is a pointer affordance only.
        */}
      <div className="sheet-dismiss" aria-hidden onClick={onClose} />
      <div className="sheet" ref={panel}>
        <div className="sheet-grab" aria-hidden />

        <div className="sheet-head">
          <div>
            <div className="card-label">Your cart</div>
            <div className="card-title">{cart.restaurant_name ?? 'Nothing yet'}</div>
          </div>
          <button type="button" className="icon-btn" aria-label="Close cart" onClick={onClose}>
            &times;
          </button>
        </div>

        <div className="sheet-body">
          {cart.items.map((item) => (
            <div key={item.dish_id} className="line">
              <span className="qty">{item.qty}x</span>
              <Mark type={item.veg_type} />
              <span className="name">{item.name}</span>
              <span className="price">Rs {item.line_total}</span>
            </div>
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

        {cart.eta_minutes !== null && (
          <p className="sheet-note">Arrives in about {cart.eta_minutes} minutes.</p>
        )}

        <div className="actions">
          <button
            type="button"
            className="btn-primary"
            onClick={() => {
              onClose();
              onAsk('place the order');
            }}
          >
            Review and place - Rs {cart.total}
          </button>
          <button
            type="button"
            className="btn-ghost"
            onClick={() => {
              onClose();
              onAsk('empty my cart');
            }}
          >
            Clear
          </button>
        </div>

        <p className="sheet-foot">
          Genie prices the cart and asks before anything is ordered. This button just asks it to.
        </p>
      </div>
    </div>
  );
}
