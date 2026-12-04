import { mkdtempSync, readdirSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { download, MAX_DOWNLOAD_BYTES, MAX_REDIRECTS } from "./demo-media";

/*
 * Demo media downloads (admin-triggered) are bounded like any outgoing request: 15 MB at most, read as a stream and
 * aborted past it; a timeout; at most 3 redirects, each to an https URL. A fake fetch stands in for the network.
 * Mirrored in rust/crates/demo/tests/media.rs.
 */

let cache: string;
beforeEach(() => {
  const root = mkdtempSync(path.join(tmpdir(), "oc-demo-media-"));
  process.env.STORAGE_DIR = root;
  cache = path.join(root, "_demo-cache");
});
afterEach(() => {
  vi.unstubAllGlobals();
  delete process.env.DEMO_FETCH_TIMEOUT_MS;
});

const cached = () => readdirSync(cache, { withFileTypes: true }).length;
const notCached = () => expect(() => cached()).toThrow();
const BODY = Buffer.from("GIF89a-not-a-still-image");

/** A body streamed in 1 MiB chunks, with no declared size; counts the chunks pulled. */
function stream(totalMiB: number) {
  const pulled = { n: 0 };
  const chunk = new Uint8Array(1024 * 1024);
  const body = new ReadableStream<Uint8Array>({
    pull(c) {
      if (pulled.n >= totalMiB) return c.close();
      pulled.n++;
      c.enqueue(chunk);
    },
  });
  return { body, pulled };
}

const redirect = (to: string) => new Response(null, { status: 302, headers: { location: to } });

describe("demo downloads are bounded", () => {
  it("an ordinary download goes through, redirects followed manually", async () => {
    const fetch = vi.fn(async (url: string, init: RequestInit) => {
      expect(init.redirect).toBe("manual");
      expect(init.signal).toBeInstanceOf(AbortSignal);
      return url.endsWith("/a") ? redirect("https://cdn.test/b") : new Response(new Uint8Array(BODY));
    });
    vi.stubGlobal("fetch", fetch);
    expect((await download("https://media.test/a")).equals(BODY)).toBe(true);
    expect(fetch.mock.calls.map((c) => c[0])).toEqual(["https://media.test/a", "https://cdn.test/b"]);
    expect(cached()).toBe(1);
  });

  it("a declared size over 15 MB is refused unread", async () => {
    const { body, pulled } = stream(20);
    vi.stubGlobal("fetch", vi.fn(async () => new Response(body, { headers: { "content-length": String(MAX_DOWNLOAD_BYTES + 1) } })));
    await expect(download("https://media.test/declared")).rejects.toThrow("larger than");
    expect(pulled.n).toBeLessThanOrEqual(1);
    notCached();
  });

  it("a streamed body stops being read past 15 MB", async () => {
    const { body, pulled } = stream(100);
    vi.stubGlobal("fetch", vi.fn(async () => new Response(body)));
    await expect(download("https://media.test/endless")).rejects.toThrow("larger than");
    expect(pulled.n).toBeLessThanOrEqual(17);
    notCached();
  });

  it("a server that never answers times out", async () => {
    process.env.DEMO_FETCH_TIMEOUT_MS = "50";
    vi.stubGlobal("fetch", vi.fn((_url: string, init: RequestInit) => new Promise<Response>((_, reject) => {
      init.signal!.addEventListener("abort", () => reject(init.signal!.reason));
    })));
    await expect(download("https://media.test/slow")).rejects.toThrow();
    notCached();
  });

  it("at most 3 redirects, each to an https URL", async () => {
    let n = 0;
    const loop = vi.fn(async () => redirect(`https://media.test/hop${++n}`));
    vi.stubGlobal("fetch", loop);
    await expect(download("https://media.test/loop")).rejects.toThrow("too many redirects");
    expect(loop).toHaveBeenCalledTimes(MAX_REDIRECTS + 1);

    vi.stubGlobal("fetch", vi.fn(async () => redirect("http://media.test/plain")));
    await expect(download("https://media.test/downgrade")).rejects.toThrow("non-https");
    notCached();
  });
});
