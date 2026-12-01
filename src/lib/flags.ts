/**
 * Feature flags: switches an admin flips live (Moderation → Features), no deploy needed.
 * To add one: declare it here, then guard the code with `requireFlag("key")` on the server and/or `useFlag("key")` in the UI.
 * A flag with no row in the database keeps its `default`.
 */
export const FLAGS = {
  signups: { default: true, label: "New sign-ups", description: "Anyone can create an account." },
  beta: { default: true, label: "Private beta", description: "Sign-up becomes an access request: you approve each one, and the person gets an email link to create their account." },
  feedback: { default: true, label: "Beta feedback", description: "A button in the app lets members report a problem or suggest an idea." },
  featureRequests: { default: true, label: "Feature requests", description: "Members suggest features (with images or a zip) and follow on a public board whether each one is accepted, turned down or in development. You get an email for every new request." },
  betaScore: { default: true, label: "Beta score", description: "Members earn points for the bug reports and ideas you rate and for their accepted feature requests; the beta page shows their score and a leaderboard (for the beta contest)." },
  quests: { default: true, label: "Beta quests", description: "Daily and weekly quests (open cases, trade, check in, report a bug…) earn small amounts of beta points, with levels and a points menu in the top bar. Needs the beta score." },
  purchases: { default: true, label: "Case openings", description: "Buying and opening cases (when off, the catalogue stays browsable)." },
  craft: { default: true, label: "Crafting", description: "Spending shards to open a case for free." },
  decraft: { default: true, label: "Decrafting", description: "Turning spare copies (duplicates) back into shards, from the collection or right after an opening." },
  messaging: { default: true, label: "Messaging", description: "Private messages between members and creators." },
  studio: { default: true, label: "Creator studio", description: "Becoming a creator and creating new collections." },
  ageVerification: { default: true, label: "Age verification", description: "Buying, crafting, subscribing, trading and becoming a creator require a verified age. Turn off while no verification provider is plugged in." },
  kycVerification: { default: true, label: "Identity verification", description: "Creators must have a verified identity (KYC) to submit a collection for review. Turn off while no identity provider is plugged in." },
  trading: { default: true, label: "Trading", description: "Members swap their spare copies with each other (photos for photos, never money)." },
  referrals: { default: true, label: "Referrals", description: "Members share a referral link; each account created through it and verified earns them a credit that opens any case for free." },
  streaks: { default: true, label: "Streaks", description: "Members check in on a creator's page every day; creators reward streaks with free cases." },
  foils: { default: true, label: "Foil cards", description: "Every draw has a 1 in 20 chance of giving the shiny (foil) version of its photo. When off, new draws are never foil; foils already owned stay foil, can still be traded and are never decrafted." },
  ageGate: { default: false, label: "Age gate", description: "Visitors who are not signed in confirm they are 18 or older before seeing the public pages (home page, creator pages); the choice is remembered for a year and refusing leaves the site. The pages stay in the HTML under the gate, for search engines. Off by default." },
  mcp: { default: false, label: "AI assistants (MCP)", description: "Assistants such as Claude read their own account (collections, history, draws, catalogue) and, for you, the beta queues, through /api/mcp with a token made by npm run mcp:token. Read-only. Off by default." },
  retentionPurge: { default: false, label: "Retention purge", description: "Every day, data kept past its retention period (expired sessions and links, connection logs older than a year, old email logs, stale conversations, handled reports…, see docs/RETENTION.md) is deleted, and the moderation journal records the counts. While off, the daily run only logs what it would delete; npm run retention:purge -- --dry-run shows it on demand. Never touches invoices, purchases or draws. Off by default." },
  onboardingTips: { default: false, label: "Onboarding tips", description: "A welcome card, then one short tip the first time a member opens Explore, a case, Collection, a first duplicate and Profile. Accounts that existed before the tips start with every tip seen, so switching this on only reaches new members; to try them yourself, switch it on, then Profile → Help and tips → Replay all tips. Off by default." },
  privateMedia: { default: false, label: "Private media links", description: "Photo and video links are signed for the signed-in member and expire within two hours; a link without a valid signature is refused (except unsigned links until PRIVATE_MEDIA_GRACE_UNTIL, for pages already open), and the browser keeps a photo for an hour at most. Switch off to go back to plain links. Off by default." },
  combat: { default: false, label: "Card combat", description: "Members play their photos against three trainers (solo): deterministic games, the same stats for every card whatever its rarity, no stake and no purchase; wins only earn badges and trainer levels. Only collections whose creator allowed it in the studio can be used; training cards complete a deck. Unavailable during a self-exclusion. Off by default." },
  shardsOnDecraftOnly: { default: false, label: "Shards on decraft only", description: "A drawn duplicate no longer credits shards at once: the copy joins the collection and gives its shards only when the member decrafts it, so a duplicate is never paid twice and a crafted case costs about ten duplicates, as announced. The opening screen offers to turn the duplicate into shards. Only while Decrafting is on too; a copy decrafting can never take (a foil duplicate when a foil is already held) still credits at once. Read once per opening; shards already credited stay. Off by default." },
  lang_es: { default: false, label: "Spanish (Español)", description: "Spanish is offered: the /es public pages (indexable, with hreflang), the language menu and the Spanish emails; a visitor who chose Spanish (cookie), or whose browser asks for it, is sent from the bare public pages (/, /aide…) to their /es address. App pages other than the home page stay in English or French. While off, /es answers 404 and nothing offers Spanish. The legal texts stay the French ones (which prevail) until a lawyer validates a Spanish version. Off by default." },
} as const satisfies Record<string, { default: boolean; label: string; description: string }>;

export type FlagKey = keyof typeof FLAGS;
export type FlagState = Record<FlagKey, boolean>;
export const FLAG_KEYS = Object.keys(FLAGS) as FlagKey[];
export const isFlagKey = (k: string): k is FlagKey => Object.hasOwn(FLAGS, k);
