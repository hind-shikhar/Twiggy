import { useEffect, useState } from 'react';
import { getMenu, type MenuResponse } from '../lib/api';
import { Rating } from '../components/DishCards';
import { Mark } from '../components/PreviewCard';
import { Page } from '../components/Layout';
import type { DishCard } from '../types';

function spiceLabel(level: number): string | null {
  if (level >= 5) return 'very spicy';
  if (level >= 4) return 'spicy';
  if (level <= 1) return 'mild';
  return null;
}

/**
 * One menu row.
 *
 * A dish the diner cannot eat keeps its place in the list, struck through, with the server's own
 * sentence underneath and no way to add it. The alternative -- quietly dropping it -- would hide
 * the single most useful thing this product does, and would make a full menu look like a short one.
 */
function Row({ dish, onAdd, canOrder }: { dish: DishCard; onAdd: (d: DishCard) => void; canOrder: boolean }) {
  const blocked = Boolean(dish.blocked_reason);
  const spice = spiceLabel(dish.spice_level);

  return (
    <li className={blocked ? 'menu-row menu-row--blocked' : 'menu-row'}>
      <div className="menu-main">
        <div className="menu-top">
          <Mark type={dish.veg_type} />
          {dish.rating > 0 && <Rating value={dish.rating} />}
          {spice && <span className={dish.spice_level >= 4 ? 'tag tag--hot' : 'tag'}>{spice}</span>}
        </div>
        <div className="menu-name">{dish.name}</div>
        <div className="menu-price">Rs {dish.price}</div>
        {blocked && <p className="dish-blocked">{dish.blocked_reason}</p>}
      </div>

      {!blocked &&
        (canOrder ? (
          <button type="button" className="dish-add menu-add" onClick={() => onAdd(dish)}>
            Add
          </button>
        ) : (
          <span className="menu-shut">Closed</span>
        ))}
    </li>
  );
}

/**
 * A restaurant's full menu (the `get_menu` tool, as a page).
 *
 * Adding goes through Genie rather than straight to the cart, so a tap and a sentence end up in the
 * same place: the agent prices the cart and asks for a yes either way, and the UI never becomes a
 * second route to an order.
 */
export function MenuPage({
  restaurantId,
  onAdd,
}: {
  restaurantId: string;
  onAdd: (dish: DishCard) => void;
}) {
  const [menu, setMenu] = useState<MenuResponse | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let live = true;
    setMenu(null);
    setError(null);
    getMenu(restaurantId)
      .then((m) => {
        if (live) setMenu(m);
      })
      .catch((err: unknown) => {
        if (live) setError(err instanceof Error ? err.message : 'Could not load that menu.');
      });
    return () => {
      live = false;
    };
  }, [restaurantId]);

  if (error) {
    return (
      <Page>
        <div className="notice notice--block">{error}</div>
      </Page>
    );
  }

  if (!menu) {
    return (
      <Page>
        <div className="rest rest--skeleton" aria-hidden>
          <span className="skeleton skeleton--text" style={{ width: '60%', height: 18 }} />
          <span className="skeleton skeleton--text" style={{ width: '40%' }} />
        </div>
        <ul className="menu-list" aria-hidden>
          {[0, 1, 2, 3, 4].map((i) => (
            <li key={i} className="menu-row">
              <div className="menu-main">
                <span className="skeleton skeleton--text" style={{ width: 60 }} />
                <span className="skeleton skeleton--text" style={{ width: '70%', height: 15 }} />
                <span className="skeleton skeleton--text" style={{ width: 50 }} />
              </div>
            </li>
          ))}
        </ul>
      </Page>
    );
  }

  const r = menu.restaurant;

  return (
    <Page>
      <div className="menu-head">
        <div className="menu-head-top">
          <h1>{r.name}</h1>
          <Rating value={r.rating} />
        </div>
        <div className="rest-meta">
          {r.cuisine} - {r.distance_km.toFixed(1)} km - {r.eta_minutes} min - {r.price_band}
        </div>
        <div className="rest-meta">Open {r.open_hours} IST</div>
        {r.description && <p className="menu-desc">{r.description}</p>}

        <div className="rest-foot">
          {!menu.can_order_now && <span className="pill pill--shut">Closed now</span>}
          {r.data_sanitised && (
            <span className="pill pill--flag">Description sanitised</span>
          )}
        </div>
      </div>

      {menu.closed_reason && (
        <div className="notice notice--warn">
          <span>{menu.closed_reason}</span>
        </div>
      )}

      {menu.blocked_count > 0 && (
        <div className="notice notice--info">
          <span>
            {menu.safe_count} of {menu.dish_count} dishes suit you. The other {menu.blocked_count} are
            shown with the reason they are not safe, and cannot be added.
          </span>
        </div>
      )}

      <ul className="menu-list">
        {menu.dishes.map((d) => (
          <Row key={d.dish_id} dish={d} onAdd={onAdd} canOrder={menu.can_order_now} />
        ))}
      </ul>
    </Page>
  );
}
