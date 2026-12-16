import { describe, expect, it } from "vitest";
import { feedSlots, HIDE_MS, pickSource, stillHidden } from "./sponsored";

describe("feed slots", () => {
  it("put a strip after the 6th case, then every 12, never last", () => {
    expect(feedSlots(0)).toEqual([]);
    expect(feedSlots(6)).toEqual([]);
    expect(feedSlots(7)).toEqual([5]);
    expect(feedSlots(30)).toEqual([5, 17, 29].filter((i) => i < 29));
    expect(feedSlots(60)).toEqual([5, 17, 29, 41, 53]);
  });
});

describe("hidden slots", () => {
  it("stay hidden for a day", () => {
    expect(stillHidden(null, 1)).toBe(false);
    expect(stillHidden(0, HIDE_MS - 1)).toBe(true);
    expect(stillHidden(0, HIDE_MS)).toBe(false);
  });
});

describe("source", () => {
  const none = { direct: false, creator: false, network: false };
  it("follows the priority: direct, creator, network", () => {
    expect(pickSource({ preview: null, available: none })).toBeNull();
    expect(pickSource({ preview: null, available: { ...none, network: true, creator: true } })).toBe("creator");
    expect(pickSource({ preview: null, available: { direct: true, creator: true, network: true } })).toBe("direct");
  });
  it("lets the admin preview force any design", () => {
    expect(pickSource({ preview: "network", available: none })).toBe("network");
  });
});
