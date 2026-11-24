import { describe, expect, it } from "vitest";
import { DECRAFT_BATCH_SIZE, decraftBatches, runDecraftBatches, type DecraftBatchItem } from "./decraft-batches";

const copies = (photoId: string, n: number) => Array<string>(n).fill(photoId);
const total = (batch: DecraftBatchItem[]) => batch.reduce((a, i) => a + i.count, 0);

describe("decraftBatches", () => {
  it("keeps a lot of up to 200 copies in one request", () => {
    expect(decraftBatches([...copies("a", 150), ...copies("b", 50)])).toEqual([[{ photoId: "a", count: 150 }, { photoId: "b", count: 50 }]]);
    expect(decraftBatches([])).toEqual([]);
  });

  it("splits more than 200 copies into requests of 200 at most, spreading a photo over several", () => {
    const ids = [...copies("a", 450), ...copies("b", 30), ...copies("c", 1)];
    const batches = decraftBatches(ids);
    expect(batches.map(total)).toEqual([200, 200, 81]);
    expect(batches.every((b) => total(b) <= DECRAFT_BATCH_SIZE)).toBe(true);
    expect(batches).toEqual([
      [{ photoId: "a", count: 200 }],
      [{ photoId: "a", count: 200 }],
      [{ photoId: "a", count: 50 }, { photoId: "b", count: 30 }, { photoId: "c", count: 1 }],
    ]);
  });

  it("counts repeats that are not next to each other", () => {
    expect(decraftBatches(["a", "b", "a"], 2)).toEqual([[{ photoId: "a", count: 2 }], [{ photoId: "b", count: 1 }]]);
  });
});

describe("runDecraftBatches", () => {
  it("adds the shards up and keeps the latest balances and quantities", async () => {
    let call = 0;
    const r = await runDecraftBatches(copies("a", 250), async (items) => {
      call++;
      return { gained: total(items), balances: { s: call * 100 }, quantities: { a: 251 - call * 200 } };
    });
    expect(call).toBe(2);
    expect(r).toEqual({ gained: 250, balances: { s: 200 }, quantities: { a: -149 } });
  });

  it("reports what earlier requests decrafted when a later one fails", async () => {
    const err = (await runDecraftBatches(copies("a", 300), async (items) => {
      if (total(items) < 200) throw new Error("gone");
      return { gained: 200, balances: { s: 200 }, quantities: { a: 101 } };
    }).catch((e: unknown) => e)) as Error & { partial: unknown };
    expect(err.message).toBe("gone");
    expect(err.partial).toEqual({ gained: 200, balances: { s: 200 }, quantities: { a: 101 } });
  });
});
