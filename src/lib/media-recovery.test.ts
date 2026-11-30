import { describe, expect, it } from "vitest";
import { retryGuard, signedPhotoOf } from "./media-recovery";

describe("media recovery", () => {
  it("recognises signed photo URLs only (full size and thumbnail, relative or absolute)", () => {
    expect(signedPhotoOf("/api/photos/ph1/image?exp=1795802400&sig=ab_C-d")).toEqual({ id: "ph1", size: "full" });
    expect(signedPhotoOf("http://localhost:3121/api/photos/ph1/image?size=thumb&exp=1795802400&sig=x")).toEqual({ id: "ph1", size: "thumb" });
    for (const src of ["/api/photos/ph1/image", "/api/photos/ph1/image?size=thumb", "/api/photos/ph1/preview", "/api/series/s/cover", "", null, undefined]) {
      expect(signedPhotoOf(src)).toBeNull();
    }
  });

  it("retries each URL once, and never a replacement URL", () => {
    const g = retryGuard();
    expect(g.claim("a")).toBe(true);
    expect(g.claim("a")).toBe(false);
    g.remember("b");
    expect(g.claim("b")).toBe(false);
    expect(g.claim("c")).toBe(true);
  });
});
