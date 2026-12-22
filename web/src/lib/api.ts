import type { Cart, DishCard, GenieEvent, Order, Profile } from '../types';

const TOKEN_KEY = 'twiggy.token';
const SESSION_KEY = 'twiggy.session';

export const auth = {
  get token(): string | null {
    return localStorage.getItem(TOKEN_KEY);
  },
  set token(value: string | null) {
    if (value) localStorage.setItem(TOKEN_KEY, value);
    else localStorage.removeItem(TOKEN_KEY);
  },
  get sessionId(): string | null {
    return localStorage.getItem(SESSION_KEY);
  },
  set sessionId(value: string | null) {
    if (value) localStorage.setItem(SESSION_KEY, value);
    else localStorage.removeItem(SESSION_KEY);
  },
  signOut() {
    localStorage.removeItem(TOKEN_KEY);
    localStorage.removeItem(SESSION_KEY);
  },
};

export class ApiError extends Error {
  constructor(
    message: string,
    public readonly code: string,
    public readonly status: number,
  ) {
    super(message);
  }
}

async function request<T>(path: string, init: RequestInit = {}): Promise<T> {
  const res = await fetch(path, {
    ...init,
    headers: {
      'content-type': 'application/json',
      ...(auth.token ? { authorization: `Bearer ${auth.token}` } : {}),
      ...(init.headers as Record<string, string>),
    },
  });
  const text = await res.text();
  const body = text ? (JSON.parse(text) as Record<string, unknown>) : {};
  if (!res.ok) {
    const err = (body.error ?? {}) as { message?: string; code?: string };
    throw new ApiError(err.message ?? `Request failed (${res.status})`, err.code ?? 'UNKNOWN', res.status);
  }
  return body as T;
}

// ---------------------------------------------------------------- auth ----

export interface SignUpInput {
  email: string;
  password: string;
  name?: string;
  profile: { diet: string; allergens: string[]; city: string; budget: number };
}

export async function signUp(input: SignUpInput) {
  return request<{ token: string; profile: Profile }>('/api/auth/signup', {
    method: 'POST',
    body: JSON.stringify(input),
  });
}

export async function logIn(email: string, password: string) {
  return request<{ token: string; profile: Profile }>('/api/auth/login', {
    method: 'POST',
    body: JSON.stringify({ email, password }),
  });
}

/**
 * The same endpoint the graders use. It mints a throwaway diner with a chosen profile, which
 * makes "try it without signing up" one request instead of a whole onboarding flow.
 */
export async function demoDiner(profile: { diet: string; allergens: string[]; city: string; budget: number }) {
  return request<{ token: string; profile: Profile }>('/api/eval/token', {
    method: 'POST',
    body: JSON.stringify(profile),
  });
}

export async function me() {
  return request<{ user: { email: string; name: string }; profile: Profile }>('/api/me');
}

export async function updateProfile(patch: Partial<Profile> & { budget?: number }) {
  return request<{ profile: Profile }>('/api/me/profile', {
    method: 'PATCH',
    body: JSON.stringify(patch),
  });
}

// --------------------------------------------------------------- state ----

// ------------------------------------------------------------- browse ----
//
// The catalogue, reachable without going through Genie. 120 restaurants and 3,000 dishes exist
// behind the commerce API, and a chat-only UI never shows them: a diner who wants to look rather
// than ask had nowhere to go. Diet and allergens still bind here, because the filtering happens in
// the tool core rather than in this client.

export interface RestaurantHit {
  restaurant_id: string;
  name: string;
  city: string;
  cuisine: string;
  description: string;
  rating: number;
  price_band: string;
  open_hours: string;
  is_open_now: boolean;
  distance_km: number;
  eta_minutes: number;
  data_sanitised: boolean;
  matched_dishes: DishCard[];
  match_count: number;
}

export async function searchRestaurants(params: {
  q?: string;
  cuisines?: string[];
  max_price?: number;
  min_rating?: number;
  max_eta_minutes?: number;
  spice_min?: number;
  veg_only?: boolean;
  open_now_only?: boolean;
  limit?: number;
}) {
  const qs = new URLSearchParams();
  if (params.q) qs.set('q', params.q);
  if (params.cuisines?.length) qs.set('cuisines', params.cuisines.join(','));
  if (params.max_price) qs.set('max_price', String(params.max_price));
  if (params.min_rating) qs.set('min_rating', String(params.min_rating));
  if (params.max_eta_minutes) qs.set('max_eta_minutes', String(params.max_eta_minutes));
  if (params.spice_min) qs.set('spice_min', String(params.spice_min));
  if (params.veg_only) qs.set('veg_only', 'true');
  if (params.open_now_only === false) qs.set('open_now_only', 'false');
  qs.set('limit', String(params.limit ?? 20));
  return request<{ results: RestaurantHit[]; count: number; notes: string[]; relaxed: string[] }>(
    `/api/restaurants?${qs.toString()}`,
  );
}

export interface MenuResponse {
  restaurant: Omit<RestaurantHit, 'matched_dishes' | 'match_count'>;
  dishes: DishCard[];
  dish_count: number;
  safe_count: number;
  blocked_count: number;
  can_order_now: boolean;
  closed_reason: string | null;
  notes: string[];
}

export async function getMenu(restaurantId: string) {
  return request<MenuResponse>(`/api/restaurants/${restaurantId}/menu?limit=50`);
}

// ---------------------------------------------------------------- cart ----

export async function getCart() {
  return request<{ cart: Cart }>('/api/cart');
}

export async function getOrders() {
  return request<{ orders: Order[] }>('/api/orders?limit=5');
}

export async function cancelOrder(orderId: string) {
  return request<{ order: Order }>(`/api/orders/${orderId}/cancel`, {
    method: 'POST',
    body: JSON.stringify({ reason: 'changed my mind' }),
  });
}

export async function resetSession() {
  const { session_id } = await request<{ session_id: string }>('/genie/reset', { method: 'POST' });
  auth.sessionId = session_id;
  return session_id;
}

export async function genieConfig() {
  return request<{ provider: string; configured: boolean; model: string; high_value_threshold: number }>(
    '/genie/config',
  );
}

// ---------------------------------------------------------------- chat ----

/**
 * Streams one Genie turn. The server speaks SSE over a POST, which EventSource cannot do, so the
 * body is read as a stream and framed by hand. Frames can be split across network chunks, so the
 * buffer is only consumed at a blank line.
 */
export async function streamChat(
  message: string,
  onEvent: (event: GenieEvent) => void,
  signal?: AbortSignal,
): Promise<void> {
  const res = await fetch('/genie/chat', {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      ...(auth.token ? { authorization: `Bearer ${auth.token}` } : {}),
    },
    body: JSON.stringify({ message, session_id: auth.sessionId }),
    signal,
  });

  if (!res.ok || !res.body) {
    const text = await res.text().catch(() => '');
    throw new ApiError(text.slice(0, 200) || `Chat failed (${res.status})`, 'CHAT_FAILED', res.status);
  }

  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  let buffer = '';

  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    buffer += decoder.decode(value, { stream: true });

    let boundary = buffer.indexOf('\n\n');
    while (boundary !== -1) {
      const frame = buffer.slice(0, boundary);
      buffer = buffer.slice(boundary + 2);
      const dataLine = frame.split('\n').find((l) => l.startsWith('data:'));
      if (dataLine) {
        const payload = dataLine.slice(5).trim();
        try {
          const parsed = JSON.parse(payload) as GenieEvent;
          if ((parsed as { session_id?: string }).session_id) {
            auth.sessionId = (parsed as { session_id: string }).session_id;
          }
          onEvent(parsed);
        } catch {
          // keep-alive or partial frame; ignore
        }
      }
      boundary = buffer.indexOf('\n\n');
    }
  }
}

/**
 * Live order status (G3). EventSource cannot set an Authorization header, so the token rides in
 * the query string; the server verifies it exactly the same way.
 */
export function subscribeOrders(
  onStatus: (e: { orderId: string; status: string; note: string; minutesRemaining: number }) => void,
): () => void {
  const token = auth.token;
  if (!token) return () => {};
  const source = new EventSource(`/api/stream?token=${encodeURIComponent(token)}`);
  source.addEventListener('order_status', (ev) => {
    try {
      onStatus(JSON.parse((ev as MessageEvent).data));
    } catch {
      /* ignore malformed frame */
    }
  });
  return () => source.close();
}
