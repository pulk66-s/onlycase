import { beforeEach, describe, expect, it } from "vitest";
import { resetDb } from "../../test/db";
import { prisma } from "./db";
import { rateLimit } from "./ratelimit";

beforeEach(resetDb);

describe("rateLimit", () => {
  it("blocks once the max is reached, per key", async () => {
    await rateLimit("a", 2, 60_000);
    await rateLimit("a", 2, 60_000);
    await expect(rateLimit("a", 2, 60_000)).rejects.toMatchObject({ code: "RATE_LIMITED" });
    await expect(rateLimit("b", 2, 60_000)).resolves.toBeUndefined();
  });

  it("forgets attempts older than the window", async () => {
    await prisma.rateLimitHit.create({ data: { key: "c", at: new Date(Date.now() - 120_000) } });
    await rateLimit("c", 1, 60_000);
    await expect(rateLimit("c", 1, 60_000)).rejects.toMatchObject({ code: "RATE_LIMITED" });
  });

  it("stays within the limit under concurrency", async () => {
    const results = await Promise.allSettled(Array.from({ length: 10 }, () => rateLimit("d", 3, 60_000)));
    expect(results.filter((r) => r.status === "fulfilled")).toHaveLength(3);
  });
});
