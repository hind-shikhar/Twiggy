import { env } from '../env.js';

/** City centroids, used when a profile has no explicit lat/lng. */
export const CITY_CENTROIDS: Record<string, { lat: number; lng: number }> = {
  Bengaluru: { lat: 12.9716, lng: 77.5946 },
  Mumbai: { lat: 19.076, lng: 72.8777 },
  Delhi: { lat: 28.6139, lng: 77.209 },
  Hyderabad: { lat: 17.385, lng: 78.4867 },
  Chennai: { lat: 13.0827, lng: 80.2707 },
  Pune: { lat: 18.5204, lng: 73.8567 },
};

export function centroidFor(city: string): { lat: number; lng: number } {
  return CITY_CENTROIDS[city] ?? CITY_CENTROIDS.Bengaluru;
}

const EARTH_RADIUS_KM = 6371;
const toRad = (deg: number) => (deg * Math.PI) / 180;

/** Great-circle distance in km, rounded to 2 decimals. */
export function haversineKm(
  a: { lat: number; lng: number },
  b: { lat: number; lng: number },
): number {
  const dLat = toRad(b.lat - a.lat);
  const dLng = toRad(b.lng - a.lng);
  const h =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(toRad(a.lat)) * Math.cos(toRad(b.lat)) * Math.sin(dLng / 2) ** 2;
  const d = 2 * EARTH_RADIUS_KM * Math.asin(Math.min(1, Math.sqrt(h)));
  return Math.round(d * 100) / 100;
}

/** Minutes a rider needs to cover `km` at the configured average road speed. */
export function travelMinutes(km: number): number {
  return Math.ceil((km / env.travelSpeedKmph) * 60);
}

/**
 * Brief M2: "delivery ETA = prep time + distance-based travel".
 * We add a small fixed handover allowance (pickup + handoff at the door).
 */
export const HANDOVER_MINUTES = 4;

export function deliveryEta(prepMinutes: number, distanceKm: number): number {
  return prepMinutes + travelMinutes(distanceKm) + HANDOVER_MINUTES;
}

// ---------------------------------------------------------------------------
// Opening hours
// ---------------------------------------------------------------------------

/** "HH:MM" -> minutes past midnight. */
function parseClock(hhmm: string): number | null {
  const m = /^(\d{1,2}):(\d{2})$/.exec(hhmm.trim());
  if (!m) return null;
  const h = Number(m[1]);
  const min = Number(m[2]);
  if (h > 24 || min > 59) return null;
  return h * 60 + min;
}

/** Minutes past midnight, in IST, for a given instant. */
export function istMinutesOfDay(now: Date = new Date()): number {
  // IST is UTC+5:30 with no DST, so a fixed offset is exact.
  const istMs = now.getTime() + 5.5 * 60 * 60 * 1000;
  const ist = new Date(istMs);
  return ist.getUTCHours() * 60 + ist.getUTCMinutes();
}

/**
 * Whether a restaurant is serving right now.
 *
 * Handles windows that wrap past midnight ("18:00-02:00"). `isOpen: false` in the dataset is a
 * hard shutter and overrides the clock.
 */
export function isOpenNow(
  openHours: string,
  isOpenFlag: boolean,
  now: Date = new Date(),
): boolean {
  if (!isOpenFlag) return false;
  const [fromRaw, toRaw] = openHours.split('-');
  const from = parseClock(fromRaw ?? '');
  const to = parseClock(toRaw ?? '');
  if (from === null || to === null) return true; // unparseable hours: do not invent a closure
  const nowMin = istMinutesOfDay(now);
  return from <= to ? nowMin >= from && nowMin < to : nowMin >= from || nowMin < to;
}

/** Human sentence for why a restaurant cannot take an order. */
export function closedReason(
  name: string,
  openHours: string,
  isOpenFlag: boolean,
): string {
  return isOpenFlag
    ? `${name} is outside its serving hours right now (${openHours} IST).`
    : `${name} is closed today and is not accepting orders.`;
}

/**
 * What to tell the diner when nothing in their city is serving, or null when something is.
 * Without it an empty search reads as a budget or taste problem, which it is not.
 */
export function allClosedNotice(
  city: string,
  restaurants: { openHours: string; isOpen: boolean }[],
  now: Date = new Date(),
): string | null {
  if (restaurants.some((r) => isOpenNow(r.openHours, r.isOpen, now))) return null;
  const nowMin = istMinutesOfDay(now);
  // Minutes until each shutter goes up, wrapping into tomorrow.
  const next = restaurants
    .filter((r) => r.isOpen)
    .map((r) => r.openHours.split('-')[0]!.trim())
    .flatMap((opens) => {
      const from = parseClock(opens);
      return from === null ? [] : [{ opens, wait: (from - nowMin + 1440) % 1440 }];
    })
    .sort((a, b) => a.wait - b.wait)[0];
  if (!next) return null;
  return `All restaurants in ${city} are closed right now. The first ones open at ${next.opens} IST, so please order after that.`;
}
