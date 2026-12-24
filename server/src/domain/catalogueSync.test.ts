import { describe, expect, it } from 'vitest';
import { syncCatalogue, type CatalogueTx } from './catalogueSync.js';

type Item = { id: string; name: string };

function fakeDb() {
  const writes: string[] = [];
  const table = () => {
    const rows = new Map<string, Item>();
    return {
      rows,
      findMany: async () => [...rows.values()].map((r) => ({ ...r })),
      createMany: async ({ data }: { data: Item[] }) => {
        for (const r of data) {
          writes.push(`create ${r.id}`);
          rows.set(r.id, { ...r });
        }
      },
      update: async ({ where, data }: { where: { id: string }; data: Item }) => {
        writes.push(`update ${where.id}`);
        rows.set(where.id, { ...data });
      },
    };
  };
  let state: { hash: string } | null = null;
  const tx = {
    restaurant: table(),
    dish: table(),
    seedState: {
      findUnique: async () => state,
      upsert: async ({ create }: { create: { hash: string } }) => {
        state = { hash: create.hash };
      },
    },
  };
  return { tx: tx satisfies CatalogueTx<Item, Item>, writes };
}

const R = [{ id: 'R1', name: 'Spice House' }];
const D = [
  { id: 'D1', name: 'Dosa' },
  { id: 'D2', name: 'Idli' },
];

describe('syncCatalogue', () => {
  it('loads an empty database, then does nothing when the data is unchanged', async () => {
    const { tx, writes } = fakeDb();
    await syncCatalogue(tx, R, D);
    expect(writes).toEqual(['create R1', 'create D1', 'create D2']);
    writes.length = 0;
    expect(await syncCatalogue(tx, R, D)).toEqual({ changed: false });
    expect(writes).toEqual([]);
  });

  it('updates only edited records and adds new ones', async () => {
    const { tx, writes } = fakeDb();
    await syncCatalogue(tx, R, D);
    writes.length = 0;
    await syncCatalogue(tx, R, [{ id: 'D1', name: 'Masala Dosa' }, D[1]!, { id: 'D3', name: 'Vada' }]);
    expect(writes).toEqual(['update D1', 'create D3']);
  });

  it('keeps records that left the dataset', async () => {
    const { tx } = fakeDb();
    await syncCatalogue(tx, R, D);
    const result = await syncCatalogue(tx, R, [D[0]!]);
    expect(result).toMatchObject({ dishes: { orphaned: 1 } });
    expect(tx.dish.rows.has('D2')).toBe(true);
  });

  it('restores dishes that an earlier failed seed deleted', async () => {
    const { tx, writes } = fakeDb();
    await tx.restaurant.createMany({ data: R });
    writes.length = 0;
    await syncCatalogue(tx, R, D);
    expect(writes).toEqual(['create D1', 'create D2']);
  });
});
