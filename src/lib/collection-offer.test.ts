import { describe, expect, it } from "vitest";
import { collectionOffer } from "./collection-offer";

const on = { purchases: true, craft: true };
const cases = [{ slug: "golden-hour" }];

describe("collectionOffer", () => {
  it("offers buying and crafting while photos are missing", () => {
    expect(collectionOffer({ owned: 3, total: 12, buyCases: cases }, on)).toEqual({ canBuy: true, canCraft: true });
  });

  it("keeps crafting once the series is complete, so its shards stay spendable; buying is hidden", () => {
    expect(collectionOffer({ owned: 12, total: 12, buyCases: cases }, on)).toEqual({ canBuy: false, canCraft: true });
  });

  it("follows the flags, and hides buying without a case to buy", () => {
    expect(collectionOffer({ owned: 3, total: 12, buyCases: cases }, { purchases: false, craft: false })).toEqual({ canBuy: false, canCraft: false });
    expect(collectionOffer({ owned: 3, total: 12, buyCases: [] }, on).canBuy).toBe(false);
  });
});
