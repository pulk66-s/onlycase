import type { SpendAlertLevel } from "@/lib/spend-alert";
import { LOCALE_FORMAT_TAGS, type Locale } from "@/i18n/config";
import { translate } from "@/i18n/translate";
import type { MediaKind } from "@/lib/media";
import type { OpeningFx } from "@/lib/opening-fx";
import { runDecraftBatches } from "@/lib/decraft-batches";

/** Rarity of a collection (name and color chosen by its creator). */
export type TierRef = { key: string; label: string; color: string };
/** Rarity as it comes out of a draw: `level` (0-4) sets the effect intensity, `index` is its position in the collection. */
export type TierFx = TierRef & { level: number; index: number };
export type TierDef = TierRef & { shards: number };
export type PityCfgInput = { topHard: number | null; guaranteeEvery: number | null; guaranteeFrom: number };

/** Effect level palette (used for the opening build-up and the profile). */
export const LEVEL_COLORS = ["#9aa5b1", "#22c55e", "#3b82f6", "#a855f7", "#f5b301"];
export const LEVEL_NAMES = ["Most common", "Common+", "Intermediate", "Rare", "Rarest"];
const tierLookup = (tiers: readonly TierRef[], key: string): TierRef => tiers.find((t) => t.key === key) ?? { key, label: key, color: "#9aa5b1" };
export const tierOf = tierLookup;
/** Language of the interface, kept here so plain helpers (money, percentages, API errors) follow it; set by I18nProvider. */
let uiLocale: Locale = "en";
export const setUiLocale = (l: Locale) => { uiLocale = l; };
export const eur = (cents: number) => (cents / 100).toLocaleString(LOCALE_FORMAT_TAGS[uiLocale], { style: "currency", currency: "EUR" });
/** A whole amount of euros, without cents, in the interface's format ("€10", "10 €"). */
export const wholeEur = (euros: number) => euros.toLocaleString(LOCALE_FORMAT_TAGS[uiLocale], { style: "currency", currency: "EUR", maximumFractionDigits: 0 });
export const pct = (x: number, d = 1) => x.toLocaleString(LOCALE_FORMAT_TAGS[uiLocale], { style: "percent", maximumFractionDigits: d });

/** Random client seed, generated in the browser: the server cannot know it before the hash of its seed is published. */
export const randomClientSeed = () => {
  const a = new Uint8Array(12);
  crypto.getRandomValues(a);
  return [...a].map((b) => b.toString(16).padStart(2, "0")).join("");
};

export type PityCfg = { softStart: number; softStep: number; hard: number; rareEvery: number; rareFrom?: number };
export type Pity = { sinceLegendary: number; sinceRare: number };

/** Summary of the player's collection for a draw's series (returned with the draw page). */
export type CaseCollection = { series: { id: string; slug: string; title: string }; owned: number; total: number; shardBalance: number; completedAt: string | null };

export type CaseData = {
  case: { slug: string; name: string; active: boolean; priceCents: number; bundlePriceCents: number; openingFx: OpeningFx | null };
  series: { slug: string; title: string; description: string | null; photoCount: number; coverUrl: string | null; canReport: boolean };
  creator: { handle: string; displayName: string };
  rarities: (TierRef & { baseRate: number; consolidatedRate: number; photoCount: number })[];
  /** Teasers chosen by the creator: blurred server-side, safe to show to anyone. */
  previews: { id: string; title: string; rarity: TierRef; previewUrl: string }[];
  pity: PityCfg;
  collection: CaseCollection | null;
  topTier: { label: string; color: string };
  guaranteeTier: { label: string; color: string };
  me: {
    pity: Pity; legendaryGuaranteedIn: number; rareGuaranteedIn: number; nextLegendaryChance: number; softPityActive: boolean;
    weeklySpentCents: number; weeklySpendLimitCents: number | null; selfExcludedUntil: string | null; spendAlert: SpendAlertLevel | null;
  } | null;
  /** Subscriptions offered on this drop. */
  plans: PlanOffer[];
  /** The viewer's subscriptions with cases of this drop left to open. */
  subscriptions: { id: string; credits: number; planName: string }[];
  /** The viewer's streak rewards with cases of this drop left to open. */
  streakRewards: { id: string; credits: number; days: number }[];
  /** The viewer's referral credits (0 on their own drops): each one opens any drop for free. */
  referralCredits: number;
};

export type PlanOffer = {
  id: string; name: string; description: string | null; priceCents: number; intervalDays: number; casesPerInterval: number;
  case: { slug: string; name: string; priceCents: number; seriesTitle: string; coverUrl: string | null };
};
export type MySubscription = {
  id: string; status: "INCOMPLETE" | "ACTIVE" | "ENDED"; cancelAtPeriodEnd: boolean; credits: number;
  priceCents: number; intervalDays: number; casesPerInterval: number;
  currentPeriodEnd: string | null; endedAt: string | null; endReason: string | null;
  plan: { id: string; name: string; offered: boolean };
  creator: { handle: string; displayName: string };
  case: { slug: string; name: string; available: boolean; seriesTitle: string; coverUrl: string | null };
};
export type StudioPlan = {
  id: string; name: string; description: string | null; active: boolean; priceCents: number; intervalDays: number; casesPerInterval: number;
  case: { id: string; name: string; seriesTitle: string }; subscribers: number; grossCents: number; creatorShareCents: number;
};
export type Photo = {
  id: string; number: number; title: string; rarity: string; isBonus: boolean; quantity: number;
  /** How many of the copies are foil (never decrafted). */
  foils: number;
  /** Spare copies already paid at draw time (flag `shardsOnDecraftOnly`): decrafted last, they give nothing. */
  paidSpares?: number;
  imageUrl: string | null; kind: MediaKind; thumbUrl: string | null;
  /** Taken down by moderation: still counted as owned, but the image is no longer available. */
  removed: boolean;
};
/** A case of the collection that can be crafted with shards (a free opening). */
export type CraftCase = { slug: string; name: string; cost: number; openingFx: OpeningFx | null };
/** A case of the collection that can be bought straight from it (same eligibility as crafting): what its page shows publicly. */
/** Odds of one rarity, as the case page publishes them: advertised rate and real long-term rate, pity included. */
export type RarityRate = TierRef & { baseRate: number; consolidatedRate: number };
export type BuyCase = { slug: string; name: string; priceCents: number; bundlePriceCents: number; rates: RarityRate[] };
export type Collection = {
  series: { id: string; slug: string; title: string };
  /** `shards`: what decrafting a spare copy of this rarity gives. */
  tiers: (TierRef & { shards: number })[];
  owned: number; total: number; shardBalance: number; completedAt: string | null; craftCases: CraftCase[]; buyCases: BuyCase[]; photos: Photo[];
  /** Photos owned in foil at least once. */
  foils: number;
};
export type Opening = {
  index: number; rarity: string; tier: TierFx; photo: { id: string; number: number; title: string; imageUrl: string; kind: MediaKind };
  isNew: boolean; shardsGained: number;
  /** Only while `shardsOnDecraftOnly` is on: what decrafting this duplicate gives (the draw itself credited nothing). */
  decraftValue?: number;
  /** The shiny version of the photo (1 draw in 20). */
  foil: boolean;
};
export type OpenResult = {
  purchaseId: string; openings: Opening[]; pity: Pity; shardBalance: number; seriesCompleted: boolean;
};
/** Answer of POST /api/decraft. */
export type DecraftResult = { gained: number; balances: Record<string, number>; quantities: Record<string, number> };
/**
 * Decrafts spare copies, one per entry of `photoIds` (repeats allowed): they become shards of their collection.
 * The server takes at most 200 copies per request, so a bigger lot goes in several requests whose results add up.
 * On failure, the error's `partial` holds what the earlier requests already decrafted (null when none did).
 */
export function decraftCopies(photoIds: string[]): Promise<DecraftResult> {
  return runDecraftBatches(photoIds, (items) => api<DecraftResult>("/api/decraft", {
    method: "POST", headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ items }),
  }));
}
export type Fairness = {
  activeSeedHash: string; nextNonce: number; clientSeed: string | null; clientSeedBound: boolean;
  revealedSeeds: { id: string; hash: string; seed: string; nextNonce: number }[];
};
export type PublicStats = {
  totalOpenings: number;
  rarities: (TierRef & { baseRate: number; consolidatedRate: number; observedCount: number; observedRate: number })[];
};

export async function api<T>(url: string, init?: RequestInit): Promise<T> {
  const res = await fetch(url, init);
  const body = await res.json().catch(() => ({}));
  if (res.status === 401 && typeof window !== "undefined" && !url.startsWith("/api/auth/")) {
    window.dispatchEvent(new Event("oc-unauth")); // session expired: back to the login screen
  }
  if (!res.ok) {
    const code = body?.error?.code as string | undefined;
    const friendly: Record<string, string> = {
      SPEND_LIMIT_REACHED: "Weekly spending limit reached.",
      TEST_BUDGET_INSUFFICIENT: "Test budget too low: request more from your profile.",
      INSUFFICIENT_SHARDS: "Not enough shards.",
      ALREADY_OWNED: "You already own this photo.",
      NO_CREDITS: "Not enough cases left on this subscription.",
      AGE_NOT_VERIFIED: "Your age is not verified yet: verify it from your profile.",
    };
    const text = (code && friendly[code]) || body?.error?.message || code || `Error ${res.status}`;
    // Server messages arrive already translated; the local fallbacks above are English and are translated here.
    throw Object.assign(new Error(code && friendly[code] ? translate(uiLocale, text) : text), { code });
  }
  return body as T;
}

export type Profile = {
  username: string; role: "USER" | "CREATOR" | "ADMIN"; email: string; memberSince: string; ageVerifiedAt: string | null; ageCheck: "verified" | "declared"; ageCheckStatus: "PENDING" | "APPROVED" | "DECLINED" | "EXPIRED" | null; ageCheckAvailable: boolean; termsOutdated: boolean; withdrawalWaived: boolean; emailVerifiedAt: string | null; hasPassword: boolean; googleLinked: boolean;
  weeklySpendLimitCents: number | null; pendingLimit: { cents: number; effectiveAt: string } | null; selfExcludedUntil: string | null; spendAlert: SpendAlertLevel | null; spendAlertEmails: boolean; newsletter: boolean; maxWeeklyLimitCents: number; weeklySpentCents: number;
  stats: {
    openings: number; purchases: number; totalSpentCents: number; distinctPhotos: number; totalPhotos: number;
    shards: number; completedSeries: number; bestRarity: { label: string; color: string } | null; countsByLevel: number[];
  };
};
export type HistoryItem = {
  id: string; at: string; rarity: { label: string; color: string }; photo: { number: number; title: string };
  isNew: boolean; foil?: boolean; shardsGained: number; nonce: number; bundle: number;
};

/** Value of pity.hard / pity.rareEvery when the guarantee is disabled (same constant as src/lib/draw/config.ts). */
export const PITY_DISABLED = 1_000_000;

export type MarketCase = {
  slug: string; name: string; priceCents: number; bundlePriceCents: number;
  series: { slug: string; title: string; photoCount: number; coverUrl: string | null };
  creator: { handle: string; displayName: string };
  tiers: { label: string; color: string; count: number }[];
};
/** A case found by the Explorer search (GET /api/search), or one of the member's favourites. */
export type CaseHit = MarketCase & {
  createdAt: string;
  /** False for a favourite no longer on sale (case withdrawn, series archived or suspended, creator disabled). */
  onSale: boolean;
  /** Put on sale in the last 30 days. */
  isNew: boolean;
  favourite: boolean; favouritedAt: string | null;
  /** The member's progress in the case's series (bonus photos aside). */
  collection: { owned: number; total: number; complete: boolean };
};
export type SeriesHit = {
  slug: string; title: string; coverUrl: string | null; creator: { handle: string; displayName: string };
  photoCount: number; caseCount: number; caseSlug: string; fromPriceCents: number; collection: CaseHit["collection"];
};
export type SearchSort = "relevance" | "newest" | "price_asc" | "price_desc" | "name" | "recent";
export type SearchResult = {
  creators: CreatorSummary[]; series: SeriesHit[]; cases: CaseHit[];
  total: { creators: number; series: number; cases: number }; sort: SearchSort;
};
export type RecoReason ={ kind: "continue"; owned: number; total: number } | { kind: "creator"; displayName: string } | { kind: "trending" } | { kind: "new" };
export type RecoCase = MarketCase & { reason: RecoReason };
export type CreatorPublic = {
  handle: string; displayName: string; bio: string | null; verified: boolean; cases: MarketCase[]; plans: PlanOffer[];
  /** Null while streaks are switched off. */
  streak: CreatorStreak | null;
};
export type StreakGoalOffer = {
  id: string; days: number; rewardCases: number; repeat: boolean; case: { slug: string; name: string };
  /** Check-ins still needed for the next reward; null when the viewer already earned it in this streak. */
  daysLeft: number | null;
};
export type CreatorStreak = { goals: StreakGoalOffer[]; me: { current: number; best: number; checkedInToday: boolean } | null };
export type CheckInResult = { current: number; best: number; alreadyCheckedIn: boolean; rewards: { id: string; days: number; cases: number; case: { slug: string; name: string } }[] };
export type MyStreaks = {
  streaks: { creator: { handle: string; displayName: string }; current: number; best: number; checkedInToday: boolean }[];
  rewards: { id: string; days: number; credits: number; creator: { handle: string; displayName: string }; case: { slug: string; name: string; available: boolean } }[];
};
export type StudioStreakGoal = {
  id: string; days: number; rewardCases: number; repeat: boolean; active: boolean;
  case: { id: string; name: string; seriesTitle: string }; rewarded: number;
};
export type MyReferrals = {
  code: string; link: string; credits: number; creditsPerReferral: number; rewarded: number; maxRewarded: number;
  /** Accounts created through the link, latest first; `credits` is null until the account's address is verified. */
  referees: { username: string; joinedAt: string; credits: number | null }[];
};
export type CreatorSummary = { handle: string; displayName: string; verified: boolean; seriesCount: number };
export type MyCollection = {
  slug: string; title: string; creator: { displayName: string; handle: string }; owned: number; total: number; coverUrl: string | null;
  shardBalance: number; completedAt: string | null;
  /** Spare copies (bonus excluded), and thumbnails of the (up to) 4 photos obtained last, for the cover. */
  duplicates: number; thumbUrls: string[];
  /** Photos owned out of the total per rarity (bonus excluded), from most common to rarest. */
  tiers: (TierRef & { owned: number; total: number })[];
};

export type StudioPhoto = { id: string; number: number; title: string; rarity: string; isBonus: boolean; isPreview: boolean; hidden: boolean; imageUrl: string; kind: MediaKind;
  /** Added after publication, waiting for a moderator: not in the draw yet. */
  pending: boolean;
};
export type StudioCase = {
  id: string; slug: string; name: string; priceCents: number; bundlePriceCents: number; active: boolean;
  /** The drop's own image (flag `caseCovers`); null: it shows the collection's cover. */
  coverUrl: string | null;
  purchases: number; openings: number; grossCents: number; creatorShareCents: number;
  ratesPercent: number[]; pity: PityCfgInput; locked: boolean; issues: string[];
  openingFx: OpeningFx | null;
};
/** A person depicted in a collection (flag `modelReleases`): how many signed releases are on file, never their content. */
export type StudioDepicted = { id: string; alias: string; isCreator: boolean; attestedAt: string; attestationVersion: string; releases: number };
export type StudioSeries = {
  id: string; slug: string; title: string; description: string | null; status: "DRAFT" | "IN_REVIEW" | "LIVE" | "ARCHIVED" | "SUSPENDED"; reviewNote: string | null;
  coverUrl: string | null; rightsAttested: boolean; combatAllowed: boolean; depicted: StudioDepicted[]; tiers: TierDef[]; suggested: { ratesPercent: number[]; pity: PityCfgInput };
  photos: StudioPhoto[]; cases: StudioCase[];
};
export type Studio = {
  creator: {
    handle: string; displayName: string; bio: string | null; active: boolean; kycVerified: boolean;
    /** Latest identity verification (null = never started); kycAvailable = a KYC provider is configured. */
    kycStatus: "PENDING" | "APPROVED" | "DECLINED" | "EXPIRED" | null; kycAvailable: boolean;
    revenueShareBps: number; publicPage: boolean;
  } | null;
  series: StudioSeries[];
  plans: StudioPlan[];
  streaks: { onStreak: number; goals: StudioStreakGoal[] };
};

export type ConversationSummary = {
  id: string; with: { name: string; handle: string | null };
  last: { body: string; mine: boolean; createdAt: string }; unread: number;
};
export type ReportReason = "HARASSMENT" | "SEXUAL_SOLICITATION" | "THREAT" | "SPAM" | "MINOR" | "OTHER";
export type ConversationView = {
  id: string; with: { name: string; handle: string | null };
  /** "me": I blocked them; "locked": messaging is off (without saying who blocked). */
  blocked: "me" | "locked" | null;
  messages: { id: string; mine: boolean; body: string; createdAt: string; reported: boolean }[];
};
