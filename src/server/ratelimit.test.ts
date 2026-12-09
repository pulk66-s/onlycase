import { beforeEach, describe, expect, it } from "vitest";
import { resetDb } from "../../test/db";
import { prisma } from "./db";
import { clientIp, ipBucket, limitIp, limitOpenings, OPENINGS_PER_MINUTE, rateLimit } from "./ratelimit";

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

describe("limitOpenings", () => {
  it("caps openings per minute, per member", async () => {
    for (let i = 0; i < OPENINGS_PER_MINUTE; i++) await limitOpenings("u1");
    await expect(limitOpenings("u1")).rejects.toMatchObject({ code: "RATE_LIMITED" });
    await expect(limitOpenings("u2")).resolves.toBeUndefined();
  });
});

describe("clientIp", () => {
  const req = (headers: Record<string, string>) => new Request("http://x/", { headers });

  it("trusts only the address appended by the proxy, never one the client sent", () => {
    expect(clientIp(req({ "x-forwarded-for": "6.6.6.6, 203.0.113.7" }))).toBe("203.0.113.7");
    expect(clientIp(req({ "x-forwarded-for": "203.0.113.7" }))).toBe("203.0.113.7");
  });

  it("falls back to X-Real-IP, then to a fixed key", () => {
    expect(clientIp(req({ "x-real-ip": "203.0.113.8" }))).toBe("203.0.113.8");
    expect(clientIp(req({}))).toBe("local");
  });
});

describe("ipBucket", () => {
  it("keeps IPv4 addresses and the fallback as they are", () => {
    expect(ipBucket("203.0.113.7")).toBe("203.0.113.7");
    expect(ipBucket("local")).toBe("local");
  });

  it("cuts IPv6 addresses to their /64, whatever their spelling", () => {
    for (const ip of ["2001:db8:1:2::1", "2001:DB8:1:2:ffff:ffff:ffff:ffff", "2001:0db8:0001:0002:0:0:0:0", "2001:db8:1:2::1%eth0", "2001:db8:1:2:0:0:1.2.3.4"]) {
      expect(ipBucket(ip)).toBe("2001:db8:1:2::/64");
    }
    expect(ipBucket("::1")).toBe("0:0:0:0::/64");
    expect(ipBucket("fe80::")).toBe("fe80:0:0:0::/64");
  });

  it("counts an IPv4-mapped address as its IPv4 address", () => {
    expect(ipBucket("::ffff:203.0.113.7")).toBe("203.0.113.7");
    expect(ipBucket("::ffff:cb00:7107")).toBe("203.0.113.7");
  });

  it("keeps anything that isn't an address as it is", () => {
    for (const s of ["1::2::3", "1:2:3", "12345::", "::1.2.3.256", "1:2:3:4:5:6:7:8:9", "[::1]", ":::"]) expect(ipBucket(s)).toBe(s);
  });

  it("limitIp buckets the address the proxy appended", () => {
    expect(limitIp(new Request("http://x/", { headers: { "x-forwarded-for": "1.1.1.1, 2001:db8:a:b:c:d:e:f" } }))).toBe("2001:db8:a:b::/64");
  });
});
