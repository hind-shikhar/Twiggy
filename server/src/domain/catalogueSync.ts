/**
 * Brings the stored catalogue in line with the dataset.
 *
 * Does nothing when the dataset is unchanged since the last successful run. Otherwise it adds new
 * records and updates edited ones, in one transaction. It never deletes: saved orders and carts
 * reference restaurants and dishes.
 */
import { createHash } from 'node:crypto';

type Row = { id: string };

interface Table<T extends Row> {
  findMany(): Promise<T[]>;
  createMany(args: { data: T[] }): Promise<unknown>;
  update(args: { where: { id: string }; data: T }): Promise<unknown>;
}

export interface CatalogueTx<R extends Row, D extends Row> {
  restaurant: Table<R>;
  dish: Table<D>;
  seedState: {
    findUnique(args: { where: { id: string } }): Promise<{ hash: string } | null>;
    upsert(args: {
      where: { id: string };
      create: { id: string; hash: string };
      update: { hash: string };
    }): Promise<unknown>;
  };
}

export interface SyncCounts {
  added: number;
  updated: number;
  /** Stored but no longer in the dataset. Left in place. */
  orphaned: number;
}

export type SyncResult =
  | { changed: false }
  | { changed: true; restaurants: SyncCounts; dishes: SyncCounts };

const STATE_ID = 'catalogue';
// SQLite caps bound parameters, so inserts are chunked.
const CHUNK = 200;

async function syncTable<T extends Row>(table: Table<T>, rows: T[]): Promise<SyncCounts> {
  const stored = new Map((await table.findMany()).map((r) => [r.id, r]));
  const fresh: T[] = [];
  let updated = 0;

  for (const row of rows) {
    const old = stored.get(row.id);
    stored.delete(row.id);
    if (!old) {
      fresh.push(row);
    } else if ((Object.keys(row) as (keyof T)[]).some((k) => old[k] !== row[k])) {
      await table.update({ where: { id: row.id }, data: row });
      updated++;
    }
  }

  for (let i = 0; i < fresh.length; i += CHUNK) {
    await table.createMany({ data: fresh.slice(i, i + CHUNK) });
  }
  return { added: fresh.length, updated, orphaned: stored.size };
}

export async function syncCatalogue<R extends Row, D extends Row>(
  tx: CatalogueTx<R, D>,
  restaurants: R[],
  dishes: D[],
): Promise<SyncResult> {
  // Hashes the rows as stored, so a change to the sanitiser also counts as a change.
  const hash = createHash('sha256').update(JSON.stringify([restaurants, dishes])).digest('hex');
  const state = await tx.seedState.findUnique({ where: { id: STATE_ID } });
  if (state?.hash === hash) return { changed: false };

  const counts = {
    restaurants: await syncTable(tx.restaurant, restaurants),
    dishes: await syncTable(tx.dish, dishes),
  };
  await tx.seedState.upsert({
    where: { id: STATE_ID },
    create: { id: STATE_ID, hash },
    update: { hash },
  });
  return { changed: true, ...counts };
}
