/**
 * Sponsored slots (flag `sponsored`): where ads may sit and what may fill them. Pure rules, shared by the UI and its tests.
 *
 * Non-intrusive by construction: no pop-up, no interstitial, no sound, no autoplay, at most one slot in view per area,
 * never on the opening, the purchase, the collection, the messages or the payments. Targeting is contextual only (the page
 * being viewed), never the member's history: on an adult platform what one looks at reveals sensitive data (GDPR art. 9,
 * DSA art. 26(3)).
 *
 * Sources, in order of priority (option « C »): a campaign sold directly, then a creator's sponsored drop, then the ad
 * network, which is only ever loaded once a cookie consent exists (none is wired yet, so it never fills a slot for members).
 */

export const AD_SOURCES = ["direct", "creator", "network"] as const;
export type AdSource = (typeof AD_SOURCES)[number];

export const AD_PLACEMENTS = ["rail", "feed"] as const;
export type AdPlacement = (typeof AD_PLACEMENTS)[number];

/** A strip in the feed after every `FEED_EVERY` cases, never before the first `FEED_FIRST`, never as the last item. */
export const FEED_EVERY = 12;
export const FEED_FIRST = 6;

/** Indexes (0-based) of the cases after which a feed strip goes, for a list of `count` cases. */
export function feedSlots(count: number, every = FEED_EVERY, first = FEED_FIRST): number[] {
  const out: number[] = [];
  for (let i = first - 1; i < count - 1; i += every) out.push(i);
  return out;
}

/** A slot the member hid stays hidden this long (kept in the browser only). */
export const HIDE_MS = 24 * 60 * 60 * 1000;

/** Whether a slot hidden at `hiddenAt` (ms, or null) is still hidden at `now`. */
export const stillHidden = (hiddenAt: number | null, now: number) => hiddenAt !== null && now - hiddenAt < HIDE_MS;

/**
 * What fills a slot. For members only the sources that exist are used: a direct campaign (none sold yet: OnlyCase's own house
 * ads), a creator's boost (not on sale yet), never the network without consent. `preview` (admins) forces a source to judge
 * each design.
 */
export function pickSource({ preview, available }: { preview: AdSource | null; available: Record<AdSource, boolean> }): AdSource | null {
  if (preview) return preview;
  return AD_SOURCES.find((s) => available[s]) ?? null;
}
