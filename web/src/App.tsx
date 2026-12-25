import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { Cart, ChatTurn, DishCard, GenieEvent, Order, Preview, Profile, TraceStep } from './types';
import {
  auth,
  cancelOrder,
  getCart,
  getOrders,
  me,
  resetSession,
  streamChat,
  subscribeOrders,
} from './lib/api';
import { JoinGroup } from './components/JoinGroup';
import { Onboarding } from './components/Onboarding';
import { CartSheet } from './components/CartSheet';
import { AppHeader, TabBar } from './components/Layout';
import { ChatPage } from './pages/ChatPage';
import { BrowsePage } from './pages/BrowsePage';
import { MenuPage } from './pages/MenuPage';
import { OrdersPage } from './pages/OrdersPage';
import { YouPage } from './pages/YouPage';
import { useRoute, type Route } from './lib/router';

let seq = 0;
const nextId = () => `t${++seq}`;

/**
 * The sentence a tapped dish becomes.
 *
 * It carries the dish_id, which looks redundant next to the name and is not. The diner tapped one
 * specific row, so that identity is already known -- leaving the agent to re-derive it from a name
 * means a search, and a search can land somewhere else. It did: asked to "add Pani Puri from Chaat
 * House 49", one model searched, read the menu and added Chole Bhature instead. Naming the id
 * removes the guess rather than hoping a better model does not make it.
 */
function addSentence(dish: DishCard): string {
  return `add ${dish.name} (dish_id ${dish.dish_id}) from ${dish.restaurant_name}`;
}

/** Reads a reply aloud when the diner ordered by voice (bonus: speech in and out). */
function speak(text: string) {
  if (!('speechSynthesis' in window)) return;
  const utterance = new SpeechSynthesisUtterance(text.replace(/Rs /g, 'rupees '));
  utterance.lang = 'en-IN';
  utterance.rate = 1.05;
  window.speechSynthesis.cancel();
  window.speechSynthesis.speak(utterance);
}

export default function App() {
  const [profile, setProfile] = useState<Profile | null>(null);
  const [booting, setBooting] = useState(true);
  const [turns, setTurns] = useState<ChatTurn[]>([]);
  const [cart, setCart] = useState<Cart | null>(null);
  const [orders, setOrders] = useState<Order[]>([]);
  const [busy, setBusy] = useState(false);
  const [spentPreviews, setSpentPreviews] = useState<string[]>([]);
  const [cartOpen, setCartOpen] = useState(false);
  const abortRef = useRef<AbortController | null>(null);

  // ---- boot: resume an existing token if there is one ----
  useEffect(() => {
    (async () => {
      if (!auth.token) {
        setBooting(false);
        return;
      }
      try {
        const [{ profile: p }, { cart: c }, { orders: list }] = await Promise.all([me(), getCart(), getOrders()]);
        setProfile(p);
        setCart(c);
        setOrders(list);
      } catch {
        // A stale or revoked token: start clean rather than showing a broken shell.
        auth.signOut();
      } finally {
        setBooting(false);
      }
    })();
  }, []);

  // ---- live order updates (G3) ----
  useEffect(() => {
    if (!profile) return;
    return subscribeOrders(async () => {
      const { orders: list } = await getOrders();
      setOrders(list);
    });
  }, [profile]);

  const patchLast = useCallback((fn: (turn: ChatTurn) => ChatTurn) => {
    setTurns((list) => {
      if (list.length === 0) return list;
      const copy = [...list];
      copy[copy.length - 1] = fn(copy[copy.length - 1]);
      return copy;
    });
  }, []);

  const send = useCallback(
    async (text: string, viaVoice = false) => {
      setBusy(true);
      const genieId = nextId();
      setTurns((list) => [
        ...list,
        { id: nextId(), role: 'user', text, trace: [] },
        { id: genieId, role: 'genie', text: '', streaming: true, trace: [] },
      ]);

      const controller = new AbortController();
      abortRef.current = controller;

      const handle = (event: GenieEvent) => {
        // A turn abandoned by "New" must not write into the conversation that replaced it.
        if (controller.signal.aborted) return;
        switch (event.type) {
          case 'turn_start':
            patchLast((t) => ({ ...t, decision: event.decision, rationale: event.rationale }));
            break;
          case 'status':
            // The server narrates steps a diner would otherwise wait through in silence.
            patchLast((t) => ({ ...t, status: event.text }));
            break;
          case 'text_delta':
            patchLast((t) => ({ ...t, text: t.text + event.delta }));
            break;
          case 'message':
            // The final text is authoritative: streaming may have been interrupted mid-token.
            patchLast((t) => ({ ...t, text: event.text, status: undefined }));
            if (viaVoice) speak(event.text);
            break;
          case 'tool_call':
            patchLast((t) => ({
              ...t,
              trace: [...t.trace, { id: event.id, name: event.name, args: event.args } as TraceStep],
            }));
            break;
          case 'tool_result':
            patchLast((t) => ({
              ...t,
              trace: t.trace.map((s) =>
                s.id === event.id
                  ? { ...s, ok: event.ok, summary: event.summary, code: event.code, durationMs: event.durationMs }
                  : s,
              ),
            }));
            break;
          case 'results':
            patchLast((t) => {
              const seen = new Set((t.dishes ?? []).map((d) => `${d.dish_id}-${d.restaurant_id}`));
              const fresh = event.dishes.filter((d) => !seen.has(`${d.dish_id}-${d.restaurant_id}`));
              return { ...t, dishes: [...(t.dishes ?? []), ...fresh] };
            });
            break;
          case 'cart': {
            setCart(event.cart);
            // An order card for a cart that has since changed loses its button.
            const contents = (c: { items: { dish_id: string; qty: number }[] }) =>
              c.items.map((i) => `${i.dish_id}x${i.qty}`).sort().join();
            const now = contents(event.cart);
            setTurns((list) => {
              const stale = list.flatMap((t) =>
                t.preview && contents(t.preview.cart) !== now ? [t.preview.confirmation_id] : [],
              );
              if (stale.length) setSpentPreviews((spent) => [...spent, ...stale]);
              return list;
            });
            break;
          }
          case 'preview':
            patchLast((t) => ({ ...t, preview: event.preview }));
            break;
          case 'order':
            setOrders((list) => [event.order, ...list.filter((o) => o.order_id !== event.order.order_id)]);
            patchLast((t) => ({ ...t, order: event.order }));
            break;
          case 'done':
            patchLast((t) => ({
              ...t,
              streaming: false,
              stats: { toolCalls: event.stats.toolCalls, latencyMs: event.stats.latencyMs, model: event.stats.model },
            }));
            break;
          case 'error':
            patchLast((t) => ({ ...t, streaming: false, error: true, text: event.message }));
            break;
        }
      };

      try {
        await streamChat(text, handle, controller.signal);
      } catch (err) {
        if (controller.signal.aborted) return;
        patchLast((t) => ({
          ...t,
          streaming: false,
          error: true,
          text: err instanceof Error ? err.message : 'Genie could not answer.',
        }));
      } finally {
        // An abandoned turn leaves busy alone: it may already belong to a newer one.
        if (!controller.signal.aborted) {
          patchLast((t) => ({ ...t, streaming: false }));
          setBusy(false);
          abortRef.current = null;
        }
        // Keep the cart bar honest even if the turn ended without a cart event.
        getCart().then(({ cart: c }) => setCart(c)).catch(() => {});
      }
    },
    [patchLast],
  );

  const confirmPreview = useCallback(
    (preview: Preview) => {
      // The button is just a convenient way to say yes: it goes through the same agent turn, so
      // the order is still placed by the tool chain and not by a side door in the UI.
      setSpentPreviews((list) => [...list, preview.confirmation_id]);
      void send('yes, place the order');
    },
    [send],
  );

  const pickDish = useCallback(
    (dish: DishCard) => {
      void send(addSentence(dish));
    },
    [send],
  );

  const doCancel = useCallback(async (orderId: string) => {
    const { order: updated } = await cancelOrder(orderId);
    setOrders((list) => list.map((o) => (o.order_id === updated.order_id ? updated : o)));
  }, []);

  const newChat = useCallback(async () => {
    // Stop any reply still in flight, or the composer stays locked until it finishes.
    abortRef.current?.abort();
    abortRef.current = null;
    setBusy(false);
    await resetSession();
    setTurns([]);
  }, []);

  const allergenLabel = useMemo(
    () => (profile?.allergens.length ? profile.allergens.map((a) => a.replace('_', ' ')).join(', ') : null),
    [profile],
  );

  const [route, go] = useRoute();

  /*
   * A shared group-order link, before anything else.
   *
   * Checked ahead of the boot and profile branches because a friend following this link has no
   * account and needs none -- sending them through onboarding would ask them to sign in to add a
   * dish to someone else's cart.
   */
  if (route.name === 'join') {
    return (
      <div className="app">
        <JoinGroup code={route.code} />
      </div>
    );
  }

  if (booting) {
    return (
      <div className="app">
        <div className="empty" style={{ marginTop: '40vh' }}>
          <p>Loading Twiggy...</p>
        </div>
      </div>
    );
  }

  if (!profile) {
    return (
      <div className="app">
        <Onboarding onReady={setProfile} />
      </div>
    );
  }

  const live = orders.find((o) => o.status !== 'DELIVERED' && o.status !== 'CANCELLED') ?? null;

  /*
   * Adding from a menu or a card is phrased as a sentence and sent through Genie, then the diner is
   * taken to the conversation to see it priced. The UI deliberately has no route of its own into
   * the cart: one path to an order, and it goes past a preview and a yes.
   */
  const addThroughGenie = (dish: DishCard) => {
    go({ name: 'chat' });
    void send(addSentence(dish));
  };

  const headerFor = (): { title?: string; back?: () => void } => {
    switch (route.name) {
      case 'browse':
        return { title: `Restaurants in ${profile.city}` };
      case 'menu':
        return { title: 'Menu', back: () => go({ name: 'browse' }) };
      case 'orders':
        return { title: 'Your orders' };
      case 'you':
        return { title: 'Your profile' };
      default:
        return {};
    }
  };

  const head = headerFor();

  return (
    <div className="app">
      <AppHeader
        profile={profile}
        title={head.title}
        back={head.back}
        right={
          route.name === 'chat' ? (
            <button className="chip" onClick={newChat} title="Start a new conversation">
              New
            </button>
          ) : undefined
        }
      />

      {route.name === 'chat' && (
        <ChatPage
          profile={profile}
          turns={turns}
          cart={cart}
          order={live}
          busy={busy}
          spentPreviews={spentPreviews}
          allergenLabel={allergenLabel}
          onSend={(t, viaVoice) => void send(t, viaVoice)}
          onConfirm={confirmPreview}
          onPickDish={pickDish}
          onCancel={(id) => void doCancel(id)}
          onOpenCart={() => setCartOpen(true)}
        />
      )}

      {route.name === 'browse' && <BrowsePage go={go} cityLabel={profile.city} />}

      {route.name === 'menu' && <MenuPage restaurantId={route.restaurantId} onAdd={addThroughGenie} />}

      {route.name === 'orders' && <OrdersPage orders={orders} onCancel={(id) => void doCancel(id)} />}

      {route.name === 'you' && <YouPage profile={profile} onChange={setProfile} />}

      {route.name !== 'chat' && cart && cart.items.length > 0 && (
        <button type="button" className="cartbar" onClick={() => setCartOpen(true)} aria-haspopup="dialog">
          <span>
            {cart.item_count} item{cart.item_count > 1 ? 's' : ''}
            {cart.restaurant_name ? ` from ${cart.restaurant_name}` : ''}
          </span>
          <span className="chev" aria-hidden>
            view
          </span>
          <span className="total">Rs {cart.total}</span>
        </button>
      )}

      <TabBar active={route.name} go={go} />

      {cartOpen && cart && cart.items.length > 0 && (
        <CartSheet
          cart={cart}
          onClose={() => setCartOpen(false)}
          onAsk={(m) => {
            go({ name: 'chat' });
            void send(m);
          }}
        />
      )}
    </div>
  );
}
