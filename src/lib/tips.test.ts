import { describe, expect, it } from "vitest";
import { HELP_PAGES } from "@/components/help-content";
import { FLAGS } from "./flags";
import { accountReadApplies, applyTipsAction, isTipId, TIP_HELP, TIP_IDS, tipToShow } from "./tips";

const fresh = { seen: [], off: false };

describe("which tip shows when", () => {
  it("shows nothing while the flag is off, before the account is read, or once tips are off", () => {
    expect(tipToShow(false, fresh, "explore")).toBeNull();
    expect(tipToShow(true, null, "explore")).toBeNull();
    expect(tipToShow(true, { seen: [], off: true }, "explore", true)).toBeNull();
  });

  it("welcomes first on Explore, then shows its tip, then nothing", () => {
    expect(tipToShow(true, fresh, "explore")).toBe("welcome");
    expect(tipToShow(true, { seen: ["welcome"], off: false }, "explore")).toBe("explore");
    expect(tipToShow(true, { seen: ["welcome", "explore"], off: false }, "explore")).toBeNull();
  });

  it("shows each screen's tip once", () => {
    expect(tipToShow(true, fresh, "case")).toBe("case");
    expect(tipToShow(true, { seen: ["case"], off: false }, "case")).toBeNull();
    expect(tipToShow(true, fresh, "collection")).toBe("collection");
    expect(tipToShow(true, fresh, "profile")).toBe("profile");
    expect(tipToShow(true, fresh, null)).toBeNull();
  });

  it("puts a first duplicate before the screen's tip, and only once", () => {
    expect(tipToShow(true, fresh, "case", true)).toBe("duplicate");
    expect(tipToShow(true, fresh, null, true)).toBe("duplicate");
    expect(tipToShow(true, { seen: ["duplicate"], off: false }, "case", true)).toBe("case");
  });

  it("is off by default behind its flag", () => {
    expect(FLAGS.onboardingTips.default).toBe(false);
  });
});

describe("tip actions", () => {
  it("marks a tip seen once", () => {
    expect(applyTipsAction(fresh, { seen: "case" })).toEqual({ seen: ["case"], off: false });
    expect(applyTipsAction({ seen: ["case"], off: false }, { seen: "case" })).toEqual({ seen: ["case"], off: false });
  });

  it("turns tips off and on without forgetting what was seen", () => {
    expect(applyTipsAction({ seen: ["case"], off: false }, { off: true })).toEqual({ seen: ["case"], off: true });
    expect(applyTipsAction({ seen: ["case"], off: true }, { off: false })).toEqual({ seen: ["case"], off: false });
  });

  it("starts over on reset: nothing seen, tips back on", () => {
    expect(applyTipsAction({ seen: [...TIP_IDS], off: true }, { reset: true })).toEqual({ seen: [], off: false });
    expect(applyTipsAction({ seen: [...TIP_IDS], off: false }, { reset: true, seen: "welcome" })).toEqual({ seen: ["welcome"], off: false });
  });

  it("knows its ids and leads each tip to an existing help page", () => {
    expect(isTipId("welcome")).toBe(true);
    expect(isTipId("shards")).toBe(false);
    for (const id of TIP_IDS) expect(HELP_PAGES.some((p) => p.id === TIP_HELP[id])).toBe(true);
  });
});

describe("account reads against changes made meanwhile", () => {
  it("applies a read when nothing changed or was pending", () => {
    expect(accountReadApplies({ seq: 0, pending: 0 }, { seq: 0, pending: 0 })).toBe(true);
    // Changes that were all stored before the read started.
    expect(accountReadApplies({ seq: 3, pending: 0 }, { seq: 3, pending: 0 })).toBe(true);
  });

  it("ignores a read that started before a dismissal made since (the tip would come back)", () => {
    expect(accountReadApplies({ seq: 0, pending: 0 }, { seq: 1, pending: 1 })).toBe(false);
    // Even once that change is stored: its own answer already set the state.
    expect(accountReadApplies({ seq: 0, pending: 0 }, { seq: 1, pending: 0 })).toBe(false);
  });

  it("ignores a read that started while a change was still on its way", () => {
    expect(accountReadApplies({ seq: 1, pending: 1 }, { seq: 1, pending: 0 })).toBe(false);
    expect(accountReadApplies({ seq: 1, pending: 1 }, { seq: 1, pending: 1 })).toBe(false);
  });
});
