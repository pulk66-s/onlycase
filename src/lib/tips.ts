/**
 * Onboarding tips (« Astuces au bon moment »): no tutorial, a welcome card on the first visit to Explore, then one short
 * tip the first time the member reaches each key screen. Seen tips are stored on the account (`User.tipsSeen`), so they
 * follow the member across devices; `User.tipsOff` turns them all off. Behind the `onboardingTips` flag.
 *
 * Legal: no tip points at a buy button or invites to open a case; the case tip shows the case's odds and the profile tip
 * the spending limit and self-exclusion (see docs/LEGAL_TODO.md).
 */
export const TIP_IDS = ["welcome", "explore", "case", "collection", "duplicate", "profile"] as const;
export type TipId = (typeof TIP_IDS)[number];
export const isTipId = (s: string): s is TipId => (TIP_IDS as readonly string[]).includes(s);

/** The screens that have a tip of their own. Explore shows the welcome card first, then its tip. */
export type TipSurface = "explore" | "case" | "collection" | "profile";
export const SURFACE_TIPS: Record<TipSurface, TipId[]> = {
  explore: ["welcome", "explore"],
  case: ["case"],
  collection: ["collection"],
  profile: ["profile"],
};

/** Help guide page each tip's « Learn more → » opens (ids of src/components/help-content.ts). */
export const TIP_HELP: Record<TipId, string> = {
  welcome: "basics", explore: "explore", case: "odds", collection: "collection", duplicate: "shards", profile: "control",
};

export type TipsState = { seen: readonly string[]; off: boolean };
/** Body of PUT /api/me/tips: mark one tip seen, turn every tip off or on, or start over (all unseen, tips on). */
export type TipsAction = { seen?: TipId; off?: boolean; reset?: true };

/**
 * The tip to show right now, if any: none while the flag is off, before the account is read, or once the member turned
 * tips off. A first duplicate (`duplicatePending`, set after an opening stage closes) comes first; otherwise the first
 * unseen tip of the screen.
 */
export function tipToShow(enabled: boolean, state: TipsState | null, surface: TipSurface | null, duplicatePending = false): TipId | null {
  if (!enabled || !state || state.off) return null;
  if (duplicatePending && !state.seen.includes("duplicate")) return "duplicate";
  if (!surface) return null;
  return SURFACE_TIPS[surface].find((id) => !state.seen.includes(id)) ?? null;
}

/** What an action does to the state: `reset` first (nothing seen, tips on), then `off`, then `seen` (once). */
export function applyTipsAction(state: TipsState, action: TipsAction): { seen: string[]; off: boolean } {
  const seen = action.reset ? [] : [...state.seen];
  let off = action.reset ? false : state.off;
  if (action.off !== undefined) off = action.off;
  if (action.seen && !seen.includes(action.seen)) seen.push(action.seen);
  return { seen, off };
}

/** Changes sent to the account so far (`seq`) and how many of them are still on their way (`pending`). */
export type TipsSync = { seq: number; pending: number };

/**
 * Whether an account read (GET /api/me) may replace the tips on screen. Only when no change was made since the read
 * started and none was still on its way then: otherwise the server may have answered before storing it, and the read
 * would bring a dismissed tip back. In that case the answer of the latest PUT /api/me/tips sets the state; with nothing
 * pending, the account stays the authority.
 */
export const accountReadApplies = (atStart: TipsSync, now: TipsSync) => atStart.pending === 0 && atStart.seq === now.seq;
