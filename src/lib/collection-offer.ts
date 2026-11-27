/**
 * What the Collection tab's « Complete the collection » panel offers for a series. Buying only makes sense while photos
 * are missing; crafting stays available once the series is complete, so the member can still spend its shards (crafting
 * is only reachable from there).
 */
export function collectionOffer(
  coll: { owned: number; total: number; buyCases: readonly unknown[] },
  flags: { purchases: boolean; craft: boolean },
) {
  const missing = coll.total - coll.owned;
  return {
    canBuy: flags.purchases && coll.buyCases.length > 0 && missing > 0,
    canCraft: flags.craft,
  };
}
