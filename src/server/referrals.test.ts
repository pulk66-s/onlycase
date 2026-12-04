import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import sharp from "sharp";
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { MAX_REWARDED_REFERRALS, REFERRAL_CODE_RE, REFERRAL_CREDITS } from "@/lib/referral";
import { resetDb } from "../../test/db";
import { settleBackground } from "./background";
import { decideAccessRequest, listAccessRequests, requestAccess } from "./access-requests";
import { loginWithGoogle, register, verifyEmail } from "./accounts";
import { addPhoto, createCase, createSeries, enableCreator, publishSeries } from "./creator";
import { prisma } from "./db";
import { setFlag } from "./flags";
import { approveSeries } from "./moderation";
import { getMyReferrals, openWithReferralCredits, referrerByCode, rewardReferral } from "./referrals";
import { setClientSeed } from "./seeds";
import { createUser } from "./users";

const sent: { to: string; subject: string; text: string }[] = [];
vi.mock("./mail", () => ({
  appUrl: () => "http://app.test",
  mails: {
    verify: (to: string, link: string) => ({ to, subject: "verify", text: link }),
    accessApproved: (to: string, name: string, link: string) => ({ to, subject: "approved", text: `${name} ${link}` }),
  },
  sendMail: async (m: { to: string; subject: string; text: string }) => { sent.push(m); },
}));

beforeAll(() => { process.env.STORAGE_DIR = mkdtempSync(path.join(tmpdir(), "oc-test-")); });

const verifyToken = (to: string) => new URL(sent.filter((m) => m.to === to && m.subject === "verify").at(-1)!.text).searchParams.get("token")!;
const inviteOf = (to: string) => new URL(sent.filter((m) => m.to === to && m.subject === "approved").at(-1)!.text.split(" ").at(-1)!).searchParams.get("invite")!;
const signup = async (email: string, username: string, referralCode: string | null) => {
  await register({ email, username, password: "a-strong-password", acceptTerms: true, adult: true, referralCode });
  await settleBackground(); // the verification email leaves after the answer
};
const credits = async (id: string) => (await prisma.user.findUniqueOrThrow({ where: { id }, select: { referralCredits: true } })).referralCredits;

let referrerId: string, code: string;

beforeEach(async () => {
  await resetDb();
  sent.length = 0;
  await prisma.featureFlag.create({ data: { key: "beta", enabled: false } });
  referrerId = (await createUser({ email: "parrain@test.local", username: "parrain", ageVerifiedAt: new Date() })).id;
  await prisma.user.update({ where: { id: referrerId }, data: { emailVerifiedAt: new Date() } });
  code = (await getMyReferrals(referrerId)).code;
});

describe("referral link", () => {
  it("gives every member one stable code, and a link carrying it", async () => {
    expect(code).toMatch(REFERRAL_CODE_RE);
    const again = await getMyReferrals(referrerId);
    expect(again).toMatchObject({ code, link: `http://app.test/?ref=${code}`, credits: 0, rewarded: 0, creditsPerReferral: REFERRAL_CREDITS, referees: [] });
  });

  it("resolves a code whatever its case, never for a banned member or while referrals are off", async () => {
    expect(await referrerByCode(code.toLowerCase())).toMatchObject({ id: referrerId, username: "parrain" });
    expect(await referrerByCode("not-a-code")).toBeNull();
    await prisma.user.update({ where: { id: referrerId }, data: { bannedAt: new Date() } });
    expect(await referrerByCode(code)).toBeNull();
    await prisma.user.update({ where: { id: referrerId }, data: { bannedAt: null } });
    await setFlag(referrerId, "referrals", false);
    expect(await referrerByCode(code)).toBeNull();
  });
});

describe("rewards", () => {
  it("remembers the referrer at sign-up and credits them once the address is verified, only once", async () => {
    await signup("filleul@test.local", "filleul", code);
    const referee = await prisma.user.findUniqueOrThrow({ where: { email: "filleul@test.local" } });
    expect(referee.referredById).toBe(referrerId);
    expect(await credits(referrerId)).toBe(0); // not verified yet

    await verifyEmail(verifyToken("filleul@test.local"));
    expect(await credits(referrerId)).toBe(REFERRAL_CREDITS);
    expect(await rewardReferral(referee.id)).toBe(false); // a replay never rewards twice
    expect(await credits(referrerId)).toBe(REFERRAL_CREDITS);

    const mine = await getMyReferrals(referrerId);
    expect(mine).toMatchObject({ credits: REFERRAL_CREDITS, rewarded: 1, referees: [{ username: "filleul", credits: REFERRAL_CREDITS }] });
  });

  it("ignores an unknown code, and a sign-up without a code has no referrer", async () => {
    await signup("a@test.local", "aaa", "ZZZZZZZZ");
    await signup("b@test.local", "bbb", null);
    expect(await prisma.user.count({ where: { referredById: { not: null } } })).toBe(0);
  });

  it("rewards a Google sign-up at once (Google already verified the address)", async () => {
    await loginWithGoogle({ sub: "g-1", email: "g@test.local", emailVerified: true, name: "Gigi" }, true, code);
    expect(await credits(referrerId)).toBe(REFERRAL_CREDITS);
  });

  it("stops rewarding past the cap, and never rewards a banned referrer", async () => {
    const others = await Promise.all(Array.from({ length: MAX_REWARDED_REFERRALS }, (_, i) => createUser({ email: `o${i}@test.local`, username: `o${i}` })));
    await prisma.referral.createMany({ data: others.map((o) => ({ referrerId, refereeId: o.id, credits: REFERRAL_CREDITS })) });
    await signup("late@test.local", "late", code);
    await verifyEmail(verifyToken("late@test.local"));
    expect(await credits(referrerId)).toBe(0);
    expect((await prisma.user.findUniqueOrThrow({ where: { email: "late@test.local" } })).referredById).toBe(referrerId);

    await prisma.referral.deleteMany();
    await prisma.user.update({ where: { id: referrerId }, data: { bannedAt: new Date() } });
    const late = await prisma.user.findUniqueOrThrow({ where: { email: "late@test.local" } });
    expect(await rewardReferral(late.id)).toBe(false);
  });
});

describe("closed beta", () => {
  beforeEach(async () => { await prisma.featureFlag.update({ where: { key: "beta" }, data: { enabled: true } }); });

  it("keeps the referrer with the access request and rewards them when the invitation creates the account", async () => {
    await requestAccess({ email: "Jeanne@Test.local", firstName: "Jeanne", lastName: "Martin", username: "jeanne", creator: false, referralCode: code });
    const [req] = await listAccessRequests("PENDING");
    expect(req.referredBy).toBe("parrain");
    await decideAccessRequest(req.id, true, null);
    // The invitation is opened on another device, without the referral cookie.
    await register({ email: "", username: "jeanne", password: "a-strong-password", acceptTerms: true, adult: true, inviteToken: inviteOf("jeanne@test.local") });
    await settleBackground();
    expect((await prisma.user.findUniqueOrThrow({ where: { email: "jeanne@test.local" } })).referredById).toBe(referrerId);
    expect(await credits(referrerId)).toBe(REFERRAL_CREDITS);
  });
});

describe("opening with referral credits", () => {
  const png = (n: number) => sharp({ create: { width: 60 + n, height: 80, channels: 3, background: { r: n * 20 % 255, g: 80, b: 160 } } }).png().toBuffer();
  let slug: string, creatorUserId: string;

  beforeEach(async () => {
    creatorUserId = (await createUser({ email: "c@test.local", username: "lea", ageVerifiedAt: new Date() })).id;
    await enableCreator(creatorUserId, { handle: "lea_x", displayName: "Lea", acceptTerms: true });
    const s = await createSeries(creatorUserId, { title: "Referral series" });
    for (const [i, r] of (["COMMON", "COMMON", "UNCOMMON", "RARE", "LEGENDARY"] as const).entries()) {
      await addPhoto(creatorUserId, s.id, await png(i), { title: `P${i}`, rarity: r });
    }
    const kase = await createCase(creatorUserId, s.id, { name: "Main drop", priceCents: 299, bundlePriceCents: 2690 });
    await publishSeries(creatorUserId, s.id, true);
    await approveSeries(referrerId, s.id);
    slug = kase.slug;
    await setClientSeed(referrerId, "graine-parrain");
    await prisma.user.update({ where: { id: referrerId }, data: { referralCredits: 3 } });
  });

  it("opens any drop for free, debits the credits, and a replay returns the same draws", async () => {
    const r = await openWithReferralCredits(referrerId, slug, 2, "ref-open-1");
    expect(r.openings).toHaveLength(2);
    expect(r.credits).toBe(1);
    const again = await openWithReferralCredits(referrerId, slug, 2, "ref-open-1");
    expect(again.openings.map((o) => o.photo.id)).toEqual(r.openings.map((o) => o.photo.id));
    expect(await credits(referrerId)).toBe(1);
    const p = await prisma.purchase.findFirstOrThrow({ where: { userId: referrerId } });
    expect(p).toMatchObject({ amountCents: 0, provider: "referral", status: "FULFILLED" });
  });

  it("refuses more than the credits left, and the creator's own drops", async () => {
    await expect(openWithReferralCredits(referrerId, slug, 4, "ref-open-2")).rejects.toMatchObject({ code: "NO_CREDITS" });
    await prisma.user.update({ where: { id: creatorUserId }, data: { referralCredits: 1 } });
    await setClientSeed(creatorUserId, "graine-lea");
    await expect(openWithReferralCredits(creatorUserId, slug, 1, "ref-open-3")).rejects.toMatchObject({ code: "OWN_CASE" });
  });

  it("refuses a self-excluded member", async () => {
    await prisma.user.update({ where: { id: referrerId }, data: { selfExcludedUntil: new Date(Date.now() + 86_400_000) } });
    await expect(openWithReferralCredits(referrerId, slug, 1, "ref-open-4")).rejects.toMatchObject({ code: "SELF_EXCLUDED" });
  });
});
