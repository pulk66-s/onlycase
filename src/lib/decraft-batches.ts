/** Most copies the server decrafts in one request (same value as MAX_DECRAFT_ITEMS in src/server/decraft.ts). */
export const DECRAFT_BATCH_SIZE = 200;

export type DecraftBatchItem = { photoId: string; count: number };
export type DecraftBatchResult = { gained: number; balances: Record<string, number>; quantities: Record<string, number> };

/**
 * Splits copies to decraft, one entry per copy (repeats allowed), into requests of at most `size` copies each.
 * A photo with more spares than `size` is spread over several requests: each one leaves its copies to the next.
 */
export function decraftBatches(photoIds: string[], size = DECRAFT_BATCH_SIZE): DecraftBatchItem[][] {
  const counts = new Map<string, number>();
  for (const id of photoIds) counts.set(id, (counts.get(id) ?? 0) + 1);
  const batches: DecraftBatchItem[][] = [];
  let batch: DecraftBatchItem[] = [];
  let room = size;
  for (const [photoId, total] of counts) {
    let left = total;
    while (left > 0) {
      const count = Math.min(left, room);
      batch.push({ photoId, count });
      left -= count;
      room -= count;
      if (room === 0) { batches.push(batch); batch = []; room = size; }
    }
  }
  if (batch.length > 0) batches.push(batch);
  return batches;
}

/** Folds the answer of a later request into the earlier ones: shards add up, balances and quantities take the latest value. */
export function mergeDecraftResults(a: DecraftBatchResult, b: DecraftBatchResult): DecraftBatchResult {
  return { gained: a.gained + b.gained, balances: { ...a.balances, ...b.balances }, quantities: { ...a.quantities, ...b.quantities } };
}

/**
 * Sends the batches one after the other and adds their results up. Each request stays all or nothing on the server;
 * if one fails, the error carries `partial`, what the requests before it already decrafted (null when none did).
 */
export async function runDecraftBatches(
  photoIds: string[], send: (items: DecraftBatchItem[]) => Promise<DecraftBatchResult>, size = DECRAFT_BATCH_SIZE,
): Promise<DecraftBatchResult> {
  let done: DecraftBatchResult | null = null;
  for (const items of decraftBatches(photoIds, size)) {
    try {
      const r = await send(items);
      done = done ? mergeDecraftResults(done, r) : r;
    } catch (e) {
      throw Object.assign(e instanceof Error ? e : new Error(String(e)), { partial: done });
    }
  }
  return done ?? { gained: 0, balances: {}, quantities: {} };
}
