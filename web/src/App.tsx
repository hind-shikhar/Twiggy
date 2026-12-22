import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { Cart, ChatTurn, GenieEvent, Order, Preview, Profile, TraceStep } from './types';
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
import { ToolTrace } from './components/ToolTrace';
import { PreviewCard } from './components/PreviewCard';
import { OrderTracker } from './components/OrderTracker';
import { Composer } from './components/Composer';

let seq = 0;
const nextId = () => `t${++seq}`;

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
  const [order, setOrder] = useState<Order | null>(null);
  const [busy, setBusy] = useState(false);
  const [spentPreviews, setSpentPreviews] = useState<string[]>([]);
  const chatRef = useRef<HTMLDivElement>(null);
  const abortRef = useRef<AbortController | null>(null);

  // ---- boot: resume an existing token if there is one ----
  useEffect(() => {
    (async () => {
      if (!auth.token) {
        setBooting(false);
        return;
      }
      try {
        const [{ profile: p }, { cart: c }, { orders }] = await Promise.all([me(), getCart(), getOrders()]);
        setProfile(p);
        setCart(c);
        const live = orders.find((o) => o.status !== 'DELIVERED' && o.status !== 'CANCELLED') ?? orders[0];
        if (live) setOrder(live);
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
      const { orders } = await getOrders();
      const live = orders.find((o) => o.status !== 'DELIVERED' && o.status !== 'CANCELLED') ?? orders[0];
      if (live) setOrder(live);
    });
  }, [profile]);

  useEffect(() => {
    chatRef.current?.scrollTo({ top: chatRef.current.scrollHeight, behavior: 'smooth' });
  }, [turns]);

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
        switch (event.type) {
          case 'turn_start':
            patchLast((t) => ({ ...t, decision: event.decision, rationale: event.rationale }));
            break;
          case 'text_delta':
            patchLast((t) => ({ ...t, text: t.text + event.delta }));
            break;
          case 'message':
            // The final text is authoritative: streaming may have been interrupted mid-token.
            patchLast((t) => ({ ...t, text: event.text }));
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
          case 'cart':
            setCart(event.cart);
            break;
          case 'preview':
            patchLast((t) => ({ ...t, preview: event.preview }));
            break;
          case 'order':
            setOrder(event.order);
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
        patchLast((t) => ({
          ...t,
          streaming: false,
          error: true,
          text: err instanceof Error ? err.message : 'Genie could not answer.',
        }));
      } finally {
        patchLast((t) => ({ ...t, streaming: false }));
        setBusy(false);
        abortRef.current = null;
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

  const doCancel = useCallback(async (orderId: string) => {
    const { order: updated } = await cancelOrder(orderId);
    setOrder(updated);
  }, []);

  const newChat = useCallback(async () => {
    await resetSession();
    setTurns([]);
    setOrder(null);
  }, []);

  const allergenLabel = useMemo(
    () => (profile?.allergens.length ? profile.allergens.map((a) => a.replace('_', ' ')).join(', ') : null),
    [profile],
  );

  /*
   * A shared group-order link, before anything else.
   *
   * Checked ahead of the boot and profile branches because a friend following this link has no
   * account and needs none -- sending them through onboarding would ask them to sign in to add a
   * dish to someone else's cart. One path test rather than a router: it is the only route here.
   */
  const joinCode = window.location.pathname.match(/^\/join\/([a-f0-9]{32})$/)?.[1];
  if (joinCode) {
    return (
      <div className="app">
        <JoinGroup code={joinCode} />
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

  return (
    <div className="app">
      <header className="header">
        <div>
          <div className="wordmark">
            Twiggy<i />
          </div>
          <div className="header-sub">Genie</div>
        </div>
        <div className="header-spacer" />
        <span className="chip" title={`Delivering to ${profile.address_line}`}>
          {profile.diet === 'nonveg' ? 'All foods' : profile.diet} - {profile.city}
        </span>
        {allergenLabel && (
          <span className="chip chip--alert" title="Enforced by the server, not just the prompt">
            no {allergenLabel}
          </span>
        )}
        <button className="chip" onClick={newChat} title="Start a new conversation">
          New
        </button>
      </header>

      <div className="chat" ref={chatRef}>
        {turns.length === 0 && (
          <div className="empty">
            <h2>What are you in the mood for?</h2>
            <p>
              Try "something spicy under Rs 300 that arrives in 30 minutes". Genie will never put
              something in your cart that you cannot eat.
            </p>
          </div>
        )}

        {turns.map((turn) =>
          turn.role === 'user' ? (
            <div key={turn.id} className="bubble bubble--user">
              {turn.text}
            </div>
          ) : (
            <div key={turn.id} style={{ display: 'contents' }}>
              {turn.decision === 'ask' && (
                <div className="reasoning">
                  <b>Asking first.</b> {turn.rationale}
                </div>
              )}
              {turn.trace.length > 0 && <ToolTrace steps={turn.trace} live={Boolean(turn.streaming)} />}
              {(turn.text || turn.streaming) && (
                <div className={turn.error ? 'bubble bubble--error' : 'bubble bubble--genie'}>
                  {turn.text}
                  {turn.streaming && <span className="caret" />}
                </div>
              )}
              {turn.preview && (
                <PreviewCard
                  preview={turn.preview}
                  pending={busy}
                  spent={spentPreviews.includes(turn.preview.confirmation_id)}
                  onConfirm={() => confirmPreview(turn.preview!)}
                  onChange={() => void send('change something')}
                />
              )}
            </div>
          ),
        )}

        {order && <OrderTracker order={order} onCancel={doCancel} />}
      </div>

      {cart && cart.items.length > 0 && (
        <div className="cartbar">
          <span>
            {cart.item_count} item{cart.item_count > 1 ? 's' : ''}
            {cart.restaurant_name ? ` from ${cart.restaurant_name}` : ''}
          </span>
          <span className="total">Rs {cart.total}</span>
        </div>
      )}

      <Composer
        onSend={(t, viaVoice) => {
          void send(t, viaVoice);
        }}
        busy={busy}
        showSuggestions={turns.length === 0}
      />

      <div className="footnote">
        Allergens, diet and the confirm-before-order rule are enforced in the commerce API, not in
        the prompt. Same tools at <code>/mcp</code>.
      </div>
    </div>
  );
}
