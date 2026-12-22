import { useEffect, useRef } from 'react';
import type { Cart, ChatTurn, DishCard, Order, Preview, Profile } from '../types';
import { ToolTrace } from '../components/ToolTrace';
import { PreviewCard } from '../components/PreviewCard';
import { OrderTracker } from '../components/OrderTracker';
import { Composer } from '../components/Composer';
import { DishCards, DishSkeleton } from '../components/DishCards';

/** Matches the server's own sense of the hour, so the greeting and its suggestions agree. */
function greeting(): string {
  const h = new Date().getHours();
  if (h < 5) return 'Up late';
  if (h < 12) return 'Good morning';
  if (h < 17) return 'Good afternoon';
  if (h < 22) return 'Good evening';
  return 'Up late';
}

/**
 * Genie's conversation.
 *
 * Everything the diner can do by tapping elsewhere in the app ends up here: the Add buttons on the
 * browse and menu pages phrase a sentence and send it through this same turn, so there is exactly
 * one path to an order and it always runs through a priced preview and a yes.
 */
export function ChatPage({
  profile,
  turns,
  cart,
  order,
  busy,
  spentPreviews,
  allergenLabel,
  onSend,
  onConfirm,
  onPickDish,
  onCancel,
  onOpenCart,
}: {
  profile: Profile;
  turns: ChatTurn[];
  cart: Cart | null;
  order: Order | null;
  busy: boolean;
  spentPreviews: string[];
  allergenLabel: string | null;
  onSend: (text: string, viaVoice?: boolean) => void;
  onConfirm: (preview: Preview) => void;
  onPickDish: (dish: DishCard) => void;
  onCancel: (orderId: string) => void;
  onOpenCart: () => void;
}) {
  const chatRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    chatRef.current?.scrollTo({ top: chatRef.current.scrollHeight, behavior: 'smooth' });
  }, [turns]);

  return (
    <>
      <div className="chat" ref={chatRef}>
        {turns.length === 0 && (
          <div className="empty">
            <div className="empty-mark" aria-hidden>
              <span />
            </div>
            <h2>{greeting()}. What are you in the mood for?</h2>
            <p>
              Ask in a sentence - "something spicy under Rs 300 that arrives in 30 minutes" - and
              Genie will search, price it and wait for your yes.
            </p>
            <ul className="empty-facts">
              <li>
                <b>{profile.diet === 'nonveg' ? 'All foods' : profile.diet}</b>
                <span>what you eat</span>
              </li>
              <li>
                <b>Rs {profile.default_budget}</b>
                <span>usual budget</span>
              </li>
              <li>
                <b>{allergenLabel ? `No ${allergenLabel}` : 'None'}</b>
                <span>allergies</span>
              </li>
            </ul>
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
              {turn.dishes && turn.dishes.length > 0 ? (
                <DishCards dishes={turn.dishes} onPick={turn.streaming ? undefined : onPickDish} />
              ) : (
                turn.streaming &&
                turn.trace.some((s) => s.name.startsWith('search') && s.ok === undefined) && <DishSkeleton />
              )}
              {turn.status && turn.streaming && (
                <div className="status-line">
                  <span className="status-dot" aria-hidden />
                  {turn.status}
                </div>
              )}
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
                  onConfirm={() => onConfirm(turn.preview!)}
                  onChange={() => onSend('change something')}
                />
              )}
            </div>
          ),
        )}

        {order && <OrderTracker order={order} onCancel={onCancel} />}
      </div>

      {cart && cart.items.length > 0 && (
        <button
          type="button"
          className="cartbar"
          onClick={onOpenCart}
          aria-haspopup="dialog"
        >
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

      <Composer
        onSend={(t, viaVoice) => onSend(t, viaVoice)}
        busy={busy}
        showSuggestions={turns.length === 0}
      />
    </>
  );
}
