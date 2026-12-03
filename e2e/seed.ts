/**
 * Deterministic, network-free data for the Playwright journeys (e2e/journeys.spec.ts). Run by Playwright's global setup
 * (e2e/global-setup.ts) against the database the server under test reads, never by hand on a real one.
 *
 * - Catalog, created once and reused by every later run: a creator, a LIVE collection of six photos (one per rarity, two
 *   commons) whose images are tiny WebPs generated here with sharp and written to STORAGE_DIR, and its case (default odds).
 * - Per run (fresh, suffixed usernames, so a run never depends on what an earlier one drew or traded): an approved beta access
 *   request with its invitation link, a buyer who has never waived the withdrawal right, a member with spare copies to
 *   decraft, and two opted-in traders. Their state is written to e2e/.run.json for the tests.
 *
 * Feature flags are left at their defaults (no FeatureFlag row): the journeys run against the same switches as a fresh install,
 * which are the ones production starts from (closed beta on, trading on, decrafting on).
 */
import "dotenv/config";
import { createHash, randomBytes } from "node:crypto";
import { mkdir, stat, writeFile } from "node:fs/promises";
import path from "node:path";
import sharp from "sharp";
import { DEFAULT_DRAW_CONFIG, DEFAULT_SHARD_CONFIG } from "@/lib/draw/config";
import { termsVersionFor } from "@/lib/legal/company";
import { DEFAULT_TIERS } from "@/lib/rarity";
import { prisma } from "@/server/db";
import { hashPassword } from "@/server/password";
import { sha256 } from "@/server/session";
import { createUser } from "@/server/users";
import { E2E_FLAGS } from "./run";

export const E2E = {
  password: "e2e-Collector-2026",
  creatorHandle: "e2e_studio",
  seriesSlug: "e2e-dunes",
  seriesTitle: "E2E Dunes",
  caseSlug: "e2e-dunes",
  caseName: "Case E2E Dunes",
} as const;

/** [title, tier index in DEFAULT_TIERS, base colour]: one photo per rarity, two commons. */
const PHOTOS: [string, number, string][] = [
  ["Sand ripple", 0, "#d9b37c"],
  ["Dry oasis", 0, "#b98b4f"],
  ["Wind ridge", 1, "#7fae6b"],
  ["Night dune", 2, "#4f74c9"],
  ["Mirage", 3, "#9b5fd6"],
  ["Sunrise crest", 4, "#f2b830"],
];

export type RunData = {
  suffix: string;
  password: string;
  caseSlug: string;
  caseName: string;
  seriesTitle: string;
  invite: { token: string; email: string; username: string };
  buyer: { email: string; username: string };
  decrafter: { email: string; username: string; photoTitle: string; spares: number };
  trader: { email: string; username: string; giveTitle: string };
  partner: { email: string; username: string; giveTitle: string };
  /** Flag journeys (e2e/flags.spec.ts): a member who has seen no tip yet, a photo owner, a combat player. */
  tipster: { email: string; username: string };
  viewer: { email: string; username: string; id: string; photoId: string; photoTitle: string };
  fighter: { email: string; username: string };
  /** Two-factor journey (flag twoFactor): a member who turns it on, then signs in with a code. */
  guardian: { email: string; username: string };
};

const storageRoot = () => path.resolve(process.env.STORAGE_DIR ?? "storage");
/** Same shape as the keys saveImage makes (src/server/storage.ts), derived from the title so reruns reuse the file. */
const keyOf = (title: string) => `photos/${createHash("sha256").update(`e2e:${title}`).digest("hex").slice(0, 32)}.webp`;

async function writePhoto(key: string, colour: string) {
  const file = path.join(storageRoot(), key);
  if (await stat(file).then(() => true, () => false)) return;
  await mkdir(path.dirname(file), { recursive: true });
  const webp = await sharp({ create: { width: 60, height: 80, channels: 3, background: colour } }).webp({ quality: 60 }).toBuffer();
  await writeFile(file, webp, { mode: 0o600 });
}

async function ensureCatalog() {
  for (const [title, , colour] of PHOTOS) await writePhoto(keyOf(title), colour);
  const existing = await prisma.case.findUnique({ where: { slug: E2E.caseSlug }, include: { series: { include: { photos: true } } } });
  if (existing) return existing.series.photos;

  const now = new Date();
  const user = await createUser({ email: "studio@e2e.onlycase.test", username: E2E.creatorHandle, ageVerifiedAt: now });
  await prisma.user.update({ where: { id: user.id }, data: verifiedAccount(now) });
  const creator = await prisma.creator.create({
    data: { userId: user.id, handle: E2E.creatorHandle, displayName: "E2E Studio", kycVerifiedAt: now },
  });
  const series = await prisma.series.create({
    data: {
      creatorId: creator.id,
      slug: E2E.seriesSlug,
      title: E2E.seriesTitle,
      description: "Test collection of the end-to-end journeys.",
      status: "LIVE",
      rightsAttestedAt: now,
      rarities: DEFAULT_TIERS,
      shardConfig: DEFAULT_SHARD_CONFIG,
      photos: {
        create: PHOTOS.map(([title, tier], i) => ({ number: i + 1, title, rarity: DEFAULT_TIERS[tier].key, storageKey: keyOf(title), isPreview: i === 0 })),
      },
    },
    include: { photos: true },
  });
  await prisma.case.create({
    data: { seriesId: series.id, slug: E2E.caseSlug, name: E2E.caseName, priceCents: 199, bundlePriceCents: 1790, drawConfig: DEFAULT_DRAW_CONFIG },
  });
  return series.photos;
}

/** A signed-up, verified adult with the current legal texts accepted (no terms gate on sign-in). */
const verifiedAccount = (now: Date) => ({
  emailVerifiedAt: now, termsAcceptedAt: now, termsVersion: termsVersionFor("en"), adultDeclaredAt: now, locale: "en",
});

async function member(username: string, passwordHash: string, extra: { tradingOptInAt?: Date } = {}) {
  const now = new Date();
  const email = `${username.replace(/_/g, "-")}@e2e.onlycase.test`;
  // Age verified as the provider would have done it: buying, decrafting and trading need it while `ageVerification` is on.
  const user = await createUser({ email, username, ageVerifiedAt: now });
  await prisma.user.update({ where: { id: user.id }, data: { ...verifiedAccount(now), passwordHash, ...extra } });
  return { id: user.id, email, username };
}

async function give(userId: string, photo: { id: string; seriesId: string }, quantity: number) {
  await prisma.inventoryItem.create({ data: { userId, photoId: photo.id, quantity, source: "DRAW" } });
  await prisma.shardBalance.upsert({ where: { userId_seriesId: { userId, seriesId: photo.seriesId } }, create: { userId, seriesId: photo.seriesId, balance: 0 }, update: {} });
}

export async function seedE2E(): Promise<RunData> {
  if (process.env.NODE_ENV === "production" && process.env.E2E_SEED !== "1") {
    throw new Error("The e2e seed only runs on a test database (set E2E_SEED=1 to confirm).");
  }
  const photos = await ensureCatalog();
  const byTitle = (title: string) => photos.find((p) => p.title === title)!;
  const suffix = Date.now().toString(36);
  const passwordHash = await hashPassword(E2E.password);

  // A run stopped half-way through a flag journey may have left its flag on: back to the defaults (e2e/flags.ts).
  await prisma.featureFlag.deleteMany({ where: { key: { in: [...E2E_FLAGS] } } });

  // Login and sign-up limits are counted per client address, and every run comes from the same one.
  await prisma.rateLimitHit.deleteMany({ where: { key: { startsWith: "login" } } });
  await prisma.rateLimitHit.deleteMany({ where: { key: { startsWith: "register" } } });

  // Closed beta: an approved access request, as the moderator's « Approve » leaves it, with the link the email would carry.
  const inviteToken = randomBytes(24).toString("hex");
  const invite = { token: inviteToken, email: `nova-${suffix}@e2e.onlycase.test`, username: `nova_${suffix}` };
  await prisma.accessRequest.create({
    data: {
      email: invite.email, firstName: "Nova", lastName: "Test", username: invite.username, status: "APPROVED", reviewedAt: new Date(),
      inviteTokenHash: sha256(inviteToken), inviteExpiresAt: new Date(Date.now() + 86_400_000),
    },
  });

  const buyer = await member(`buyer_${suffix}`, passwordHash);

  const decrafter = await member(`crafty_${suffix}`, passwordHash);
  const decraftPhoto = byTitle("Wind ridge"); // uncommon: 3 shards a copy
  await give(decrafter.id, decraftPhoto, 3);

  // The trader's spare « Sand ripple » for the partner's spare « Night dune », which the trader is missing. Traders of earlier
  // runs stop trading, so this run's partner is the only one listed.
  await prisma.user.updateMany({ where: { email: { endsWith: "@e2e.onlycase.test" }, tradingOptInAt: { not: null } }, data: { tradingOptInAt: null } });
  const trader = await member(`trader_${suffix}`, passwordHash);
  await give(trader.id, byTitle("Sand ripple"), 2);
  await give(trader.id, byTitle("Dry oasis"), 1);
  const partner = await member(`partner_${suffix}`, passwordHash, { tradingOptInAt: new Date() });
  await give(partner.id, byTitle("Night dune"), 2);
  await give(partner.id, byTitle("Dry oasis"), 1);

  // Flag journeys. Fresh accounts have seen no onboarding tip (User.tipsSeen defaults to none).
  const tipster = await member(`tipster_${suffix}`, passwordHash);
  const viewer = await member(`viewer_${suffix}`, passwordHash);
  const viewed = byTitle("Night dune");
  await give(viewer.id, viewed, 1);
  // Combat with training cards only: the collection has not allowed combat (Series.combatAllowedAt stays null).
  const fighter = await member(`fighter_${suffix}`, passwordHash);
  const guardian = await member(`guardian_${suffix}`, passwordHash);

  return {
    suffix,
    password: E2E.password,
    caseSlug: E2E.caseSlug,
    caseName: E2E.caseName,
    seriesTitle: E2E.seriesTitle,
    invite,
    buyer: { email: buyer.email, username: buyer.username },
    decrafter: { email: decrafter.email, username: decrafter.username, photoTitle: decraftPhoto.title, spares: 2 },
    trader: { email: trader.email, username: trader.username, giveTitle: "Sand ripple" },
    partner: { email: partner.email, username: partner.username, giveTitle: "Night dune" },
    tipster: { email: tipster.email, username: tipster.username },
    viewer: { email: viewer.email, username: viewer.username, id: viewer.id, photoId: viewed.id, photoTitle: viewed.title },
    fighter: { email: fighter.email, username: fighter.username },
    guardian: { email: guardian.email, username: guardian.username },
  };
}

/** `tsx e2e/seed.ts [out.json]`: seeds and writes the run's data (default e2e/.run.json). */
if (process.argv[1] && path.resolve(process.argv[1]) === path.resolve(__filename)) {
  seedE2E()
    .then(async (run) => {
      const out = process.argv[2] ?? path.join(__dirname, ".run.json");
      await writeFile(out, JSON.stringify(run, null, 2));
      console.log(`e2e seed: run ${run.suffix} → ${out}`);
    })
    .finally(() => prisma.$disconnect())
    .catch((e) => { console.error(e); process.exit(1); });
}
