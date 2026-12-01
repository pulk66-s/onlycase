import { describe, expect, it } from "vitest";
import { translator } from "@/i18n/translate";
import { decraftRecap, duplicateBadge, duplicateTag, duplicateTipLine, duplicateValue, paidOnDecraft, type DrawnCopy } from "@/lib/draw/duplicates";

const fr = translator("fr");
const en = translator("en");
/** Flag off: the draw credited the duplicate's value. */
const credited: DrawnCopy = { isNew: false, shardsGained: 10 };
/** Flag on: nothing credited, the value comes on decraft. */
const onDecraft: DrawnCopy = { isNew: false, shardsGained: 0, decraftValue: 10 };
const fresh: DrawnCopy = { isNew: true, shardsGained: 0 };

describe("opening screen: duplicate labels", () => {
  it("flag off: « Doublon · +n ✦ », counted up, and the +n✦ tag, as before", () => {
    expect(paidOnDecraft(credited)).toBe(false);
    expect(duplicateValue(credited)).toBe(10);
    expect(duplicateBadge(credited, fr, true)).toBe("Doublon · +10 ✦");
    expect(duplicateBadge(credited, fr, true, 4)).toBe("Doublon · +4 ✦");
    expect(duplicateBadge(credited, en, true)).toBe("Duplicate · +10 ✦");
    expect(duplicateTag(credited, fr)).toBe("+10✦");
    expect(decraftRecap([credited, credited, fresh], fr, true)).toBeNull();
    expect(duplicateTipLine(10, false, fr)).toBe("Tes doublons t'ont rapporté 10 éclats ✦.");
  });

  it("flag on: no « +n ✦ », the duplicate can be turned into éclats for its value", () => {
    expect(paidOnDecraft(onDecraft)).toBe(true);
    expect(duplicateValue(onDecraft)).toBe(10);
    expect(duplicateBadge(onDecraft, fr, true)).toBe("Doublon · transforme-le en éclats (+10 ✦)");
    expect(duplicateBadge(onDecraft, en, true)).toBe("Duplicate · turn it into shards (+10 ✦)");
    expect(duplicateTag(onDecraft, fr)).toBe("DOUBLON");
    expect(duplicateTipLine(1, true, fr)).toBe("Ton doublon vaut 1 éclat ✦ une fois transformé en éclats, juste après l'ouverture ou depuis Collection.");
  });

  it("flag on: a foil, or decrafting switched off, only says « Doublon »", () => {
    expect(duplicateBadge({ ...onDecraft, foil: true }, fr, true)).toBe("Doublon");
    expect(duplicateBadge(onDecraft, fr, false)).toBe("Doublon");
  });

  it("flag on: the ×10 recap sums the decraftable duplicates (foils left out)", () => {
    const three = { isNew: false, shardsGained: 0, decraftValue: 3 };
    expect(decraftRecap([onDecraft, three, fresh, { ...three, foil: true }], fr, true)).toBe("2 doublons · transforme-les en éclats (+13 ✦)");
    expect(decraftRecap([onDecraft, fresh], fr, true)).toBe("1 doublon · transforme-le en éclats (+10 ✦)");
    expect(decraftRecap([onDecraft], fr, false)).toBeNull();
    expect(decraftRecap([fresh], fr, true)).toBeNull();
  });
});
