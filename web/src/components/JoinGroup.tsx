import { useCallback, useEffect, useState } from 'react';

/**
 * The friend's side of a group order.
 *
 * Reached from a shared link and deliberately account-free: the code in the URL is the whole
 * permission, so there is nothing to sign in to. It can read this one cart and add to it. It
 * cannot place the order, and the host's allergens and diet are enforced server-side on every
 * addition -- a refusal here is the server declining, not this page deciding.
 */

interface MenuDish {
  dish_id: string;
  name: string;
  price: number;
  veg_type: 'veg' | 'nonveg' | 'egg';
  spice_level: number;
  allergens: string[];
}

interface GroupItem {
  dish_id: string;
  name: string;
  qty: number;
  line_total: number;
  added_by: string | null;
}

interface GroupView {
  host: string;
  cart: { items: GroupItem[]; subtotal: number; total: number; restaurant_name: string | null };
  menu: MenuDish[];
}

const NAME_KEY = 'twiggy.group.name';

export function JoinGroup({ code }: { code: string }) {
  const [view, setView] = useState<GroupView | null>(null);
  const [name, setName] = useState(() => localStorage.getItem(NAME_KEY) ?? '');
  const [naming, setNaming] = useState(() => !localStorage.getItem(NAME_KEY));
  const [error, setError] = useState<string | null>(null);
  const [note, setNote] = useState<string | null>(null);
  const [busyDish, setBusyDish] = useState<string | null>(null);
  const [gone, setGone] = useState(false);

  const load = useCallback(async () => {
    const res = await fetch(`/api/group/${code}`);
    if (res.status === 404) {
      setGone(true);
      return;
    }
    if (!res.ok) {
      setError('Could not load this order.');
      return;
    }
    setView((await res.json()) as GroupView);
  }, [code]);

  useEffect(() => {
    void load();
    // The host and other friends are adding at the same time, so keep it fresh.
    const t = setInterval(() => void load(), 5000);
    return () => clearInterval(t);
  }, [load]);

  const add = async (dish: MenuDish) => {
    setBusyDish(dish.dish_id);
    setError(null);
    setNote(null);
    try {
      const res = await fetch(`/api/group/${code}/items`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ name, dish_id: dish.dish_id, qty: 1 }),
      });
      const body = await res.json().catch(() => ({}));
      if (res.status === 404) {
        setGone(true);
        return;
      }
      if (!res.ok) {
        setError(body?.error?.message ?? 'Could not add that.');
        return;
      }
      setNote(`Added ${dish.name}.`);
      await load();
    } finally {
      setBusyDish(null);
    }
  };

  if (gone) {
    return (
      <div className="onboard">
        <h1>
          This order
          <br />
          has closed.
        </h1>
        <p className="lede">
          The host has already placed it, or the link has expired. Ask them for a new one.
        </p>
      </div>
    );
  }

  if (naming) {
    return (
      <div className="onboard">
        <h1>
          Join the
          <br />
          group order.
        </h1>
        <p className="lede">
          Add what you want and the host pays and places it. No account needed.
        </p>
        <div className="field">
          <label htmlFor="join-name">Your name, so they know whose dish is whose</label>
          <input
            id="join-name"
            value={name}
            onChange={(e) => setName(e.target.value)}
            placeholder="Asha"
            onKeyDown={(e) => {
              if (e.key === 'Enter' && name.trim()) {
                localStorage.setItem(NAME_KEY, name.trim());
                setNaming(false);
              }
            }}
          />
        </div>
        <div className="actions" style={{ padding: '6px 0 0' }}>
          <button
            className="btn-primary"
            disabled={!name.trim()}
            onClick={() => {
              localStorage.setItem(NAME_KEY, name.trim());
              setNaming(false);
            }}
          >
            Continue
          </button>
        </div>
      </div>
    );
  }

  if (!view) {
    return (
      <div className="empty" style={{ marginTop: '40vh' }}>
        <p>Loading the order...</p>
      </div>
    );
  }

  const mine = view.cart.items.filter((i) => i.added_by === name.trim());

  return (
    <div className="onboard">
      <h1>
        {view.host}&rsquo;s
        <br />
        group order.
      </h1>
      <p className="lede">
        {view.cart.restaurant_name
          ? `Everything comes from ${view.cart.restaurant_name}. `
          : ''}
        You are adding as <strong>{name.trim()}</strong>.{' '}
        <button className="btn-ghost" onClick={() => setNaming(true)}>
          Change
        </button>
      </p>

      {error && <div className="form-error">{error}</div>}
      {note && <div className="notice notice--info">{note}</div>}

      <div className="field">
        <div className="group-label">In the cart ({view.cart.items.length})</div>
        {view.cart.items.length === 0 ? (
          <p className="footnote">Nothing yet. Add the first thing.</p>
        ) : (
          <div className="totals">
            {view.cart.items.map((i) => (
              <div className="line" key={i.dish_id}>
                <span>
                  {i.qty} x {i.name}
                  {i.added_by ? <span className="footnote"> &middot; {i.added_by}</span> : null}
                </span>
                <span>Rs {i.line_total}</span>
              </div>
            ))}
            <div className="line">
              <strong>Total so far</strong>
              <strong>Rs {view.cart.total}</strong>
            </div>
          </div>
        )}
        {mine.length > 0 && (
          <p className="footnote">
            Yours: {mine.map((i) => `${i.qty} x ${i.name}`).join(', ')}
          </p>
        )}
      </div>

      <div className="field">
        <div className="group-label">Add something</div>
        {view.menu.map((d) => (
          <div className="line" key={d.dish_id}>
            <span>
              <span className={`mark${d.veg_type === 'veg' ? '' : d.veg_type === 'egg' ? ' mark--egg' : ' mark--nonveg'}`} />{' '}
              {d.name}
              <span className="footnote"> &middot; Rs {d.price}</span>
            </span>
            <button className="btn-ghost" disabled={busyDish === d.dish_id} onClick={() => void add(d)}>
              {busyDish === d.dish_id ? 'Adding...' : 'Add'}
            </button>
          </div>
        ))}
      </div>

      <p className="footnote">
        Only {view.host} can place this order. Their allergies and diet apply to everything in the
        cart, so some dishes will be refused.
      </p>
    </div>
  );
}
