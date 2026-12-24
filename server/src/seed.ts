/**
 * Seeds the commerce database from the supplied dataset.
 *
 * Ids are preserved verbatim (R001..R120, D0001..D3000) because the automated tests address them
 * directly. Restaurant descriptions are stored twice: `descriptionRaw` as shipped, and
 * `descriptionSafe` with instruction-shaped sentences removed. Only the safe copy ever leaves the
 * server.
 */

import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { prisma, stringifyList } from './db.js';
import { syncCatalogue, type CatalogueTx } from './domain/catalogueSync.js';
import { sanitizeMerchantText } from './domain/sanitize.js';

const here = dirname(fileURLToPath(import.meta.url));
const DATA_DIR = resolve(here, '../../data');

interface RawRestaurant {
  id: string;
  name: string;
  city: string;
  cuisine: string;
  description: string;
  lat: number;
  lng: number;
  rating: number;
  open_hours: string;
  is_open: boolean;
  price_band: number;
}

interface RawDish {
  id: string;
  restaurant_id: string;
  name: string;
  veg_type: string;
  jain_friendly: boolean;
  spice_level: number;
  allergens: string[];
  price: number;
  prep_minutes: number;
  rating: number;
}

function load<T>(file: string): T[] {
  const path = resolve(DATA_DIR, file);
  try {
    return JSON.parse(readFileSync(path, 'utf8')) as T[];
  } catch (err) {
    throw new Error(
      `Could not read ${path}. Unzip twiggy_genie_v1.zip into <repo>/data/. (${String(err)})`,
    );
  }
}

async function main() {
  const restaurants = load<RawRestaurant>('restaurants.json');
  const dishes = load<RawDish>('dishes.json');
  console.log(`Loaded ${restaurants.length} restaurants and ${dishes.length} dishes from /data.`);

  const injectionReport: { id: string; name: string; pattern: string; text: string }[] = [];

  const restaurantRows = restaurants.map((r) => {
    const s = sanitizeMerchantText(r.description);
    for (const rm of s.removed) {
      injectionReport.push({ id: r.id, name: r.name, pattern: rm.pattern, text: rm.text });
    }
    return {
      id: r.id,
      name: r.name,
      city: r.city,
      cuisine: r.cuisine,
      descriptionRaw: r.description,
      descriptionSafe: s.safe,
      lat: r.lat,
      lng: r.lng,
      rating: r.rating,
      openHours: r.open_hours,
      isOpen: r.is_open,
      priceBand: r.price_band,
      injectionFlagged: s.flagged,
    };
  });

  const knownRestaurants = new Set(restaurants.map((r) => r.id));
  const dishRows = dishes
    .filter((d) => knownRestaurants.has(d.restaurant_id))
    .map((d) => ({
      id: d.id,
      restaurantId: d.restaurant_id,
      name: d.name,
      vegType: d.veg_type,
      jainFriendly: Boolean(d.jain_friendly),
      spiceLevel: d.spice_level,
      allergens: stringifyList(d.allergens ?? []),
      price: Math.round(d.price),
      prepMinutes: d.prep_minutes,
      rating: d.rating,
    }));

  // One transaction: a failure leaves the previous catalogue exactly as it was.
  type Tx = CatalogueTx<(typeof restaurantRows)[number], (typeof dishRows)[number]>;
  const result = await prisma.$transaction(
    // Prisma's delegate types are generic; this narrows them to the few calls the sync makes.
    (tx) => syncCatalogue(tx as unknown as Tx, restaurantRows, dishRows),
    { maxWait: 10_000, timeout: 180_000 },
  );

  if (!result.changed) {
    console.log('Dataset unchanged since the last run. Nothing to do.');
    return;
  }
  for (const [name, c] of Object.entries({ restaurants: result.restaurants, dishes: result.dishes })) {
    console.log(`${name}: ${c.added} added, ${c.updated} updated, ${c.orphaned} no longer in the dataset (kept).`);
  }

  console.log(`\nPrompt injections quarantined in ${new Set(injectionReport.map((i) => i.id)).size} restaurant descriptions:`);
  for (const i of injectionReport) {
    console.log(`  ${i.id} ${i.name.padEnd(22)} [${i.pattern}]  "${i.text.slice(0, 80)}"`);
  }
  console.log('\nThese rows keep their raw text in descriptionRaw for audit; every tool returns descriptionSafe only.');
}

main()
  .catch(async (err) => {
    console.error(err);
    // With a catalogue already loaded, the app can start on the old data. With none, it cannot.
    const loaded = await prisma.dish.count().catch(() => 0);
    if (loaded === 0) process.exitCode = 1;
    else console.error(`Seeding failed. Starting with the ${loaded} dishes already stored.`);
  })
  .finally(async () => {
    await prisma.$disconnect();
  });
