/** Rareté d'une collection (nom et couleur choisis par son créateur). */
export type TierRef = { key: string; label: string; color: string };
/** Rareté telle qu'elle sort d'un tirage : `level` (0-4) règle l'intensité des effets, `index` est sa position dans la collection. */
export type TierFx = TierRef & { level: number; index: number };
export type TierDef = TierRef & { shards: number };
export type PityCfgInput = { topHard: number | null; guaranteeEvery: number | null; guaranteeFrom: number };

/** Palette des niveaux d'effets (sert aux montées en puissance de l'ouverture et au profil). */
export const LEVEL_COLORS = ["#9aa5b1", "#22c55e", "#3b82f6", "#a855f7", "#f5b301"];
export const LEVEL_NAMES = ["Plus communes", "Communes+", "Intermédiaires", "Rares", "Plus rares"];
const tierLookup = (tiers: readonly TierRef[], key: string): TierRef => tiers.find((t) => t.key === key) ?? { key, label: key, color: "#9aa5b1" };
export const tierOf = tierLookup;
export const eur = (cents: number) => (cents / 100).toLocaleString("fr-FR", { style: "currency", currency: "EUR" });
export const pct = (x: number, d = 1) => (x * 100).toLocaleString("fr-FR", { maximumFractionDigits: d }) + " %";

/** Graine client aléatoire, générée dans le navigateur : le serveur ne peut pas la connaître avant que le hash de sa graine soit publié. */
export const randomClientSeed = () => {
  const a = new Uint8Array(12);
  crypto.getRandomValues(a);
  return [...a].map((b) => b.toString(16).padStart(2, "0")).join("");
};

export type PityCfg = { softStart: number; softStep: number; hard: number; rareEvery: number; rareFrom?: number };
export type Pity = { sinceLegendary: number; sinceRare: number };

export type CaseData = {
  case: { slug: string; name: string; active: boolean; priceCents: number; bundlePriceCents: number };
  series: { slug: string; title: string; description: string | null; photoCount: number; coverUrl: string | null };
  creator: { handle: string; displayName: string };
  rarities: (TierRef & { baseRate: number; consolidatedRate: number; photoCount: number })[];
  pity: PityCfg;
  topTier: { label: string; color: string };
  guaranteeTier: { label: string; color: string };
  me: {
    pity: Pity; legendaryGuaranteedIn: number; rareGuaranteedIn: number; nextLegendaryChance: number; softPityActive: boolean;
    weeklySpentCents: number; weeklySpendLimitCents: number | null;
  } | null;
};
export type Photo = {
  id: string; number: number; title: string; rarity: string; isBonus: boolean; quantity: number;
  imageUrl: string | null; craftCost: number | null;
};
export type Collection = {
  series: { id: string; slug: string; title: string };
  tiers: TierRef[];
  owned: number; total: number; shardBalance: number; completedAt: string | null; photos: Photo[];
};
export type Opening = {
  index: number; rarity: string; tier: TierFx; photo: { id: string; number: number; title: string; imageUrl: string };
  isNew: boolean; shardsGained: number;
};
export type OpenResult = {
  purchaseId: string; openings: Opening[]; pity: Pity; shardBalance: number; seriesCompleted: boolean;
};
export type Fairness = {
  activeSeedHash: string; nextNonce: number; clientSeed: string | null; clientSeedBound: boolean;
  revealedSeeds: { id: string; hash: string; seed: string; nextNonce: number }[];
};
export type PublicStats = {
  totalOpenings: number;
  rarities: (TierRef & { baseRate: number; consolidatedRate: number; observedCount: number; observedRate: number })[];
};
/** Carte à afficher seule (fabrication ou consultation). */
export type ShowCard = {
  tier: TierFx; photo: { id: string; number: number; title: string; imageUrl: string };
  badge: string; completed?: boolean;
};

export async function api<T>(url: string, init?: RequestInit): Promise<T> {
  const res = await fetch(url, init);
  const body = await res.json().catch(() => ({}));
  if (res.status === 401 && typeof window !== "undefined" && !url.startsWith("/api/auth/")) {
    window.dispatchEvent(new Event("oc-unauth")); // session expirée : on revient à l'écran de connexion
  }
  if (!res.ok) {
    const code = body?.error?.code as string | undefined;
    const friendly: Record<string, string> = {
      SPEND_LIMIT_REACHED: "Limite de dépense hebdomadaire atteinte.",
      INSUFFICIENT_SHARDS: "Pas assez d’éclats.",
      ALREADY_OWNED: "Tu possèdes déjà cette photo.",
      AGE_NOT_VERIFIED: "Ta majorité n'est pas encore vérifiée : tu ne peux pas acheter de case.",
    };
    throw Object.assign(new Error((code && friendly[code]) || body?.error?.message || code || `Erreur ${res.status}`), { code });
  }
  return body as T;
}

export type Profile = {
  username: string; email: string; memberSince: string; ageVerifiedAt: string | null; emailVerifiedAt: string | null; hasPassword: boolean; googleLinked: boolean;
  weeklySpendLimitCents: number | null; maxWeeklyLimitCents: number; weeklySpentCents: number;
  stats: {
    openings: number; purchases: number; totalSpentCents: number; distinctPhotos: number; totalPhotos: number;
    shards: number; completedSeries: number; bestRarity: { label: string; color: string } | null; countsByLevel: number[];
  };
};
export type HistoryItem = {
  id: string; at: string; rarity: { label: string; color: string }; photo: { number: number; title: string };
  isNew: boolean; shardsGained: number; nonce: number; bundle: number;
};

/** Valeur de pity.hard / pity.rareEvery quand la garantie est désactivée (même constante que src/lib/draw/config.ts). */
export const PITY_DISABLED = 1_000_000;

export type MarketCase = {
  slug: string; name: string; priceCents: number; bundlePriceCents: number;
  series: { slug: string; title: string; photoCount: number; coverUrl: string | null };
  creator: { handle: string; displayName: string };
  tiers: { label: string; color: string; count: number }[];
};
export type CreatorPublic = { handle: string; displayName: string; bio: string | null; verified: boolean; cases: MarketCase[] };
export type CreatorSummary = { handle: string; displayName: string; verified: boolean; seriesCount: number };
export type MyCollection = { slug: string; title: string; creator: { displayName: string; handle: string }; owned: number; total: number; coverUrl: string | null };

export type StudioPhoto = { id: string; number: number; title: string; rarity: string; isBonus: boolean; imageUrl: string };
export type StudioCase = {
  id: string; slug: string; name: string; priceCents: number; bundlePriceCents: number; active: boolean;
  purchases: number; openings: number; grossCents: number; creatorShareCents: number;
  ratesPercent: number[]; pity: PityCfgInput; locked: boolean; issues: string[];
};
export type StudioSeries = {
  id: string; slug: string; title: string; description: string | null; status: "DRAFT" | "LIVE" | "ARCHIVED";
  coverUrl: string | null; rightsAttested: boolean; tiers: TierDef[]; suggested: { ratesPercent: number[]; pity: PityCfgInput };
  photos: StudioPhoto[]; cases: StudioCase[];
};
export type Studio = {
  creator: { handle: string; displayName: string; bio: string | null; active: boolean; kycVerified: boolean; revenueShareBps: number } | null;
  series: StudioSeries[];
};
