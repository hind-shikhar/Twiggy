import { useCallback, useEffect, useState } from 'react';
import { searchRestaurants, type RestaurantHit } from '../lib/api';
import { hrefFor, navHandler, type Route } from '../lib/router';
import { Rating } from '../components/DishCards';
import { Page, SectionTitle } from '../components/Layout';

const CUISINES = [
  'Biryani',
  'North Indian',
  'South Indian',
  'Chinese',
  'Street Food',
  'Healthy',
  'Seafood',
  'Desserts',
];

/** The filters a diner reaches for, each one a real parameter of the commerce API's search. */
interface Filters {
  q: string;
  cuisines: string[];
  vegOnly: boolean;
  spicy: boolean;
  quick: boolean;
  topRated: boolean;
}

const EMPTY: Filters = { q: '', cuisines: [], vegOnly: false, spicy: false, quick: false, topRated: false };

function RestaurantRow({ hit, go }: { hit: RestaurantHit; go: (to: Route) => void }) {
  const to: Route = { name: 'menu', restaurantId: hit.restaurant_id };
  const cheapest = hit.matched_dishes.reduce<number | null>(
    (min, d) => (min === null || d.price < min ? d.price : min),
    null,
  );

  return (
    <li>
      <a href={hrefFor(to)} onClick={navHandler(go, to)} className="rest">
        <div className="rest-top">
          <span className="rest-name">{hit.name}</span>
          <Rating value={hit.rating} />
        </div>
        <div className="rest-meta">
          {hit.cuisine} - {hit.distance_km.toFixed(1)} km - {hit.eta_minutes} min
          {cheapest !== null && <> - from Rs {cheapest}</>}
        </div>
        {hit.matched_dishes.length > 0 && (
          <div className="rest-dishes">
            {hit.matched_dishes.slice(0, 3).map((d) => d.name).join(' - ')}
          </div>
        )}
        <div className="rest-foot">
          {!hit.is_open_now && <span className="pill pill--shut">Closed now</span>}
          {hit.data_sanitised && (
            <span
              className="pill pill--flag"
              title="This restaurant's description contained text aimed at an AI assistant. It was stripped."
            >
              Description sanitised
            </span>
          )}
          <span className="rest-count">{hit.match_count} dishes</span>
        </div>
      </a>
    </li>
  );
}

/**
 * The catalogue, browsable without asking Genie.
 *
 * Every filter here is the same parameter the MCP tool takes, hitting the same tool core, so a
 * dish the diner's diet or allergens rule out never appears -- the guardrail is not re-implemented
 * in the browser, it is simply inherited.
 */
export function BrowsePage({ go, cityLabel }: { go: (to: Route) => void; cityLabel: string }) {
  const [filters, setFilters] = useState<Filters>(EMPTY);
  const [hits, setHits] = useState<RestaurantHit[]>([]);
  const [relaxed, setRelaxed] = useState<string[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const run = useCallback(async (f: Filters) => {
    setLoading(true);
    setError(null);
    try {
      const res = await searchRestaurants({
        q: f.q.trim() || undefined,
        cuisines: f.cuisines.length ? f.cuisines : undefined,
        veg_only: f.vegOnly || undefined,
        spice_min: f.spicy ? 4 : undefined,
        max_eta_minutes: f.quick ? 30 : undefined,
        min_rating: f.topRated ? 4.5 : undefined,
        limit: 20,
      });
      setHits(res.results);
      setRelaxed(res.relaxed ?? []);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not load restaurants.');
    } finally {
      setLoading(false);
    }
  }, []);

  // Debounced, so typing a dish name does not fire a request per keystroke.
  useEffect(() => {
    const t = setTimeout(() => void run(filters), filters.q ? 280 : 0);
    return () => clearTimeout(t);
  }, [filters, run]);

  const toggle = (key: 'vegOnly' | 'spicy' | 'quick' | 'topRated') =>
    setFilters((f) => ({ ...f, [key]: !f[key] }));

  const toggleCuisine = (c: string) =>
    setFilters((f) => ({
      ...f,
      cuisines: f.cuisines.includes(c) ? f.cuisines.filter((x) => x !== c) : [...f.cuisines, c],
    }));

  const active =
    filters.cuisines.length + Number(filters.vegOnly) + Number(filters.spicy) + Number(filters.quick) + Number(filters.topRated);

  return (
    <Page>
      <div className="searchbar">
        <svg viewBox="0 0 24 24" aria-hidden focusable="false">
          <circle cx="11" cy="11" r="6.5" fill="none" stroke="currentColor" strokeWidth="2" />
          <path d="M16 16l4.5 4.5" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" />
        </svg>
        <input
          type="search"
          value={filters.q}
          placeholder={`Search dishes in ${cityLabel}`}
          aria-label="Search dishes and restaurants"
          onChange={(e) => setFilters((f) => ({ ...f, q: e.target.value }))}
        />
        {active > 0 && (
          <button type="button" className="clear-filters" onClick={() => setFilters({ ...EMPTY, q: filters.q })}>
            Clear {active}
          </button>
        )}
      </div>

      <div className="filters" role="group" aria-label="Filters">
        <button type="button" className={filters.vegOnly ? 'pill pill--on' : 'pill'} aria-pressed={filters.vegOnly} onClick={() => toggle('vegOnly')}>
          Pure veg
        </button>
        <button type="button" className={filters.spicy ? 'pill pill--on' : 'pill'} aria-pressed={filters.spicy} onClick={() => toggle('spicy')}>
          Spicy
        </button>
        <button type="button" className={filters.quick ? 'pill pill--on' : 'pill'} aria-pressed={filters.quick} onClick={() => toggle('quick')}>
          Under 30 min
        </button>
        <button type="button" className={filters.topRated ? 'pill pill--on' : 'pill'} aria-pressed={filters.topRated} onClick={() => toggle('topRated')}>
          Rated 4.5+
        </button>
        {CUISINES.map((c) => (
          <button
            key={c}
            type="button"
            className={filters.cuisines.includes(c) ? 'pill pill--on' : 'pill'}
            aria-pressed={filters.cuisines.includes(c)}
            onClick={() => toggleCuisine(c)}
          >
            {c}
          </button>
        ))}
      </div>

      {relaxed.length > 0 && (
        <div className="notice notice--info">
          <span>Nothing matched everything, so this dropped: {relaxed.join(', ')}. Your diet and allergies were never relaxed.</span>
        </div>
      )}

      {error && <div className="notice notice--block">{error}</div>}

      {loading ? (
        <ul className="rest-list" aria-hidden>
          {[0, 1, 2, 3].map((i) => (
            <li key={i} className="rest rest--skeleton">
              <span className="skeleton skeleton--text" style={{ width: '55%', height: 15 }} />
              <span className="skeleton skeleton--text" style={{ width: '40%' }} />
              <span className="skeleton skeleton--text" style={{ width: '80%' }} />
            </li>
          ))}
        </ul>
      ) : hits.length === 0 ? (
        <div className="empty">
          <h2>Nothing here</h2>
          <p>No restaurant matches those filters. Try removing one, or ask Genie instead.</p>
        </div>
      ) : (
        <>
          <SectionTitle aside={<span className="section-aside">{hits.length} places</span>}>
            {filters.q ? `"${filters.q}"` : 'Near you'}
          </SectionTitle>
          <ul className="rest-list">
            {hits.map((hit) => (
              <RestaurantRow key={hit.restaurant_id} hit={hit} go={go} />
            ))}
          </ul>
        </>
      )}
    </Page>
  );
}
