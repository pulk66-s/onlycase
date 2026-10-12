import { DEFAULT_DRAW_CONFIG, DEFAULT_SHARD_CONFIG, type DrawConfig } from "@/lib/draw/config";
import { DEFAULT_TIERS } from "@/lib/rarity";
import { prisma } from "./db";
import { createUser } from "./users";

/** Les 18 photos de la série du prototype : 7 communes, 5 peu communes, 3 rares, 2 épiques, 1 légendaire. */
export const DEMO_PHOTOS: [title: string, rarity: number][] = [
  ["Café du matin", 0], ["Balcon", 0], ["Reflet", 0], ["Ruelle", 0], ["Lecture", 0], ["Fenêtre", 0], ["Terrasse", 0],
  ["Plage", 1], ["Miroir", 1], ["Vélo", 1], ["Toits", 1], ["Marché", 1],
  ["Coucher de soleil", 2], ["Néons", 2], ["Piscine", 2],
  ["Heure dorée", 3], ["Contre-jour", 3],
  ["Golden Hour — Signature", 4],
];

/** Crée une créatrice, la série Golden Hour (LIVE) et sa case. */
export async function createDemoSeries(opts: { suffix?: string; drawConfig?: DrawConfig } = {}) {
  const s = opts.suffix ?? "";
  const creatorUser = await createUser({
    email: `luna${s}@onlycase.local`,
    username: `lunarivera${s}`,
    ageVerifiedAt: new Date(),
  });
  const creator = await prisma.creator.create({
    data: { userId: creatorUser.id, handle: `lunarivera${s}`, displayName: "Luna Rivera", kycVerifiedAt: new Date() },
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
          })),
          {
            number: 99,
            title: "Backstage — Bonus exclusif",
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
