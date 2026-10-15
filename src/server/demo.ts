import { DEFAULT_DRAW_CONFIG, DEFAULT_SHARD_CONFIG, type DrawConfig } from "@/lib/draw/config";
import { DEFAULT_TIERS } from "@/lib/rarity";
import { prisma } from "./db";
import { createUser } from "./users";

/** The 18 photos of the prototype series: 7 common, 5 uncommon, 3 rare, 2 epic, 1 legendary. */
export const DEMO_PHOTOS: [title: string, rarity: number][] = [
  ["Morning coffee", 0], ["Balcony", 0], ["Reflection", 0], ["Alley", 0], ["Reading", 0], ["Window", 0], ["Terrace", 0],
  ["Beach", 1], ["Mirror", 1], ["Bicycle", 1], ["Rooftops", 1], ["Market", 1],
  ["Sunset", 2], ["Neon lights", 2], ["Pool", 2],
  ["Golden hour", 3], ["Backlight", 3],
  ["Golden Hour — Signature", 4],
];

/** Creates a creator, the Golden Hour series (LIVE) and its case. */
export async function createDemoSeries(opts: { suffix?: string; drawConfig?: DrawConfig } = {}) {
  const s = opts.suffix ?? "";
  const creatorUser = await createUser({
    email: `luna${s}@onlycase.local`,
    username: `lunarivera${s}`,
    ageVerifiedAt: new Date(),
  });
  const creator = await prisma.creator.create({
    data: { userId: creatorUser.id, handle: `lunarivera${s}`, displayName: "[Bot] Luna Rivera", kycVerifiedAt: new Date() },
  });
  const series = await prisma.series.create({
    data: {
      creatorId: creator.id,
      slug: `golden-hour${s}`,
      title: "Golden Hour",
      status: "LIVE",
      shardConfig: DEFAULT_SHARD_CONFIG,
      rarities: DEFAULT_TIERS,
      photos: {
        create: [
          ...DEMO_PHOTOS.map(([title, r], i) => ({
            number: i + 1,
            title,
            rarity: DEFAULT_TIERS[r].key,
            storageKey: `demo/golden-hour/${i + 1}.jpg`,
            isPreview: i < 3,
          })),
          {
            number: 99,
            title: "Backstage — Exclusive bonus",
            rarity: "LEGENDARY",
            storageKey: "demo/golden-hour/bonus.jpg",
            isBonus: true,
          },
        ],
      },
    },
  });
  const kase = await prisma.case.create({
    data: {
      seriesId: series.id,
      slug: `golden-hour${s}`,
      name: "Case Golden Hour",
      priceCents: 299,
      bundlePriceCents: 2690,
      drawConfig: opts.drawConfig ?? DEFAULT_DRAW_CONFIG,
    },
  });
  return { creator, series, case: kase };
}
