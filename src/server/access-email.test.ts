import { beforeEach, describe, expect, it, vi } from "vitest";
import { resetDb } from "../../test/db";
import { GET, POST } from "@/app/api/access-requests/decide/route";
import { accessRequestedHtml, signAccessAction, verifyAccessAction } from "./access-email";
import { prisma } from "./db";

const sent: { to: string }[] = [];
vi.mock("./mail", () => ({
  appUrl: () => "http://app.test",
  mails: { accessApproved: (to: string) => ({ to, subject: "a", text: "" }), accessRejected: (to: string) => ({ to, subject: "r", text: "" }) },
  sendMail: async (m: { to: string }) => { sent.push(m); },
}));

beforeEach(async () => {
  await resetDb();
  sent.length = 0;
});

describe("signed decision links", () => {
  it("round-trips, and rejects a tampered, swapped or expired token", () => {
    const token = signAccessAction("req1", "approve", 1_000)!;
    expect(verifyAccessAction(token, 2_000)).toEqual({ id: "req1", action: "approve" });

    const [payload, sig] = token.split(".");
    const forged = Buffer.from(JSON.stringify({ id: "req1", a: "reject", exp: 9e15 })).toString("base64url");
    expect(() => verifyAccessAction(`${forged}.${sig}`, 2_000)).toThrow();
    expect(() => verifyAccessAction(`${payload}.${sig.slice(0, -2)}xx`, 2_000)).toThrow();
    expect(() => verifyAccessAction(token, 1_000 + 15 * 86_400_000)).toThrow();
    expect(() => verifyAccessAction("garbage", 2_000)).toThrow();
  });

  it("escapes what the requester typed in the email", () => {
    const html = accessRequestedHtml(
      { email: "a@b.c", firstName: "<script>x</script>", lastName: "Doe", username: "x_<b>", creator: true, message: "\"><img src=x onerror=alert(1)>" },
      { panel: "http://app.test", approve: "http://app.test/a?t=1&x=2", reject: "http://app.test/r" },
      "en",
    );
    expect(html).not.toContain("<script>x");
    expect(html).not.toContain("<img src=x");
    expect(html).toContain("&lt;script&gt;");
    expect(html).toContain('href="http://app.test/a?t=1&amp;x=2"');
  });

  it("shows who referred the person, only when someone did", () => {
    const links = { panel: "http://app.test", approve: null, reject: null };
    const req = { email: "a@b.c", firstName: "Ana", lastName: "Martin", creator: false, message: null };
    expect(accessRequestedHtml({ ...req, referrer: "max" }, links, "fr")).toContain("Parrainé·e par</td><td style=\"padding:6px 0\">@max<");
    expect(accessRequestedHtml(req, links, "fr")).not.toContain("Parrainé");
  });
});

describe("decide route", () => {
  const url = (token: string) => `http://app.test/api/access-requests/decide?t=${encodeURIComponent(token)}`;
  const post = (token: string, origin = "http://app.test") =>
    POST(new Request("http://app.test/api/access-requests/decide", { method: "POST", headers: { origin, host: "app.test" }, body: new URLSearchParams({ t: token }) }));
  const status = async () => (await prisma.accessRequest.findUniqueOrThrow({ where: { email: "fan@test.local" } })).status;

  it("only confirms on GET, decides on a same-origin POST", async () => {
    const r = await prisma.accessRequest.create({ data: { email: "fan@test.local", firstName: "Fan", lastName: "Club" } });
    const token = signAccessAction(r.id, "approve")!;

    const page = await GET(new Request(url(token)));
    expect(page.status).toBe(200);
    expect(await page.text()).toContain('method="post"');
    expect(await status()).toBe("PENDING"); // a mail scanner opening the link changes nothing

    expect((await post(token, "https://evil.example")).status).toBe(403);
    expect(await status()).toBe("PENDING");

    expect((await post(token)).status).toBe(200);
    expect(await status()).toBe("APPROVED");
    expect(sent).toEqual([{ to: "fan@test.local", subject: "a", text: "" }]);

    const again = await GET(new Request(url(token)));
    expect(await again.text()).not.toContain('method="post"');
  });

  it("refuses an invalid link", async () => {
    expect((await GET(new Request(url("nope")))).status).toBe(400);
    expect((await post("nope")).status).toBe(400);
  });
});
