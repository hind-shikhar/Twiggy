import type { DishCard } from '../types';
import { Mark } from './PreviewCard';

/**
 * The rating pill. Green above 4.0, amber below, which is the convention every Indian delivery
 * app has trained people to read at a glance.
 */
export function Rating({ value }: { value: number }) {
  if (!value) return null;
  const good = value >= 4;
  return (
    <span className={good ? 'rating' : 'rating rating--mid'} aria-label={`Rated ${value} out of 5`}>
      <svg viewBox="0 0 10 10" aria-hidden focusable="false">
        <path d="M5 0l1.3 3.2L9.7 3.6 7.2 5.9l.7 3.4L5 7.6 2.1 9.3l.7-3.4L.3 3.6l3.4-.4z" />
      </svg>
      {value.toFixed(1)}
    </span>
  );
}

function spiceLabel(level: number): string | null {
  if (level >= 5) return 'very spicy';
  if (level >= 4) return 'spicy';
  if (level <= 1) return 'mild';
  return null;
}

/**
 * One dish, as a card.
 *
 * A blocked dish is still drawn -- dimmed, struck through, with the server's own reason underneath
 * -- because "you cannot eat this, and here is why" is the single most useful thing this product
 * says. Hiding it would make the guardrail invisible at exactly the moment it is working.
 */
function Dish({ dish, onPick }: { dish: DishCard; onPick?: (dish: DishCard) => void }) {
  const blocked = Boolean(dish.blocked_reason);
  const spice = spiceLabel(dish.spice_level);

  return (
    <li className={blocked ? 'dish dish--blocked' : 'dish'}>
      <div className="dish-top">
        <Mark type={dish.veg_type} />
        <Rating value={dish.rating} />
        {spice && <span className={dish.spice_level >= 4 ? 'tag tag--hot' : 'tag'}>{spice}</span>}
      </div>

      <div className="dish-name">{dish.name}</div>
      <div className="dish-from">{dish.restaurant_name}</div>

      <div className="dish-foot">
        <span className="dish-price">Rs {dish.price}</span>
        {dish.eta_minutes !== null && <span className="dish-eta">{dish.eta_minutes} min</span>}
      </div>

      {blocked ? (
        <p className="dish-blocked">{dish.blocked_reason}</p>
      ) : onPick ? (
        <button type="button" className="dish-add" onClick={() => onPick(dish)}>
          Add
        </button>
      ) : null}
    </li>
  );
}

/**
 * The dishes a search turned up (brief G1: the trace is readable, but a trace is not food).
 *
 * Laid out as a horizontal rail rather than a list, so a handful of options cost one row of
 * height in a conversation and the reply underneath stays the thing being read.
 */
export function DishCards({
  dishes,
  onPick,
}: {
  dishes: DishCard[];
  onPick?: (dish: DishCard) => void;
}) {
  if (dishes.length === 0) return null;
  const blocked = dishes.filter((d) => d.blocked_reason).length;

  return (
    <section className="dishes" aria-label="Dishes found">
      <div className="dishes-head">
        <span>
          {dishes.length} option{dishes.length > 1 ? 's' : ''}
        </span>
        {blocked > 0 && (
          <span className="dishes-blocked">
            {blocked} you cannot eat{blocked > 1 ? '' : ''}
          </span>
        )}
      </div>
      <ul className="dish-rail">
        {dishes.map((d) => (
          <Dish key={`${d.dish_id}-${d.restaurant_id}`} dish={d} onPick={onPick} />
        ))}
      </ul>
    </section>
  );
}

/** Placeholder cards while a search is in flight, so the rail does not pop in from nothing. */
export function DishSkeleton() {
  return (
    <section className="dishes" aria-hidden>
      <div className="dishes-head">
        <span className="skeleton skeleton--text" style={{ width: 70 }} />
      </div>
      <ul className="dish-rail">
        {[0, 1, 2].map((i) => (
          <li key={i} className="dish dish--skeleton">
            <span className="skeleton skeleton--text" style={{ width: 54 }} />
            <span className="skeleton skeleton--text" style={{ width: '90%', height: 15 }} />
            <span className="skeleton skeleton--text" style={{ width: '60%' }} />
            <span className="skeleton skeleton--text" style={{ width: 44, marginTop: 'auto' }} />
          </li>
        ))}
      </ul>
    </section>
  );
}
