/*
 * Referrals, shared by the server and the UI. A member shares their link (/?ref=CODE); every account created through it earns
 * them referral credits once its email address is verified. One credit opens any case for free, offered by the platform.
 */

/** Credits earned per referred account. */
export const REFERRAL_CREDITS = 1;
/** Referred accounts that earn credits, per referrer (the ones after it still count as referrals, without reward). */
export const MAX_REWARDED_REFERRALS = 50;

/** No 0/O or 1/I/L: the code may be read aloud or typed by hand. */
const ALPHABET = "23456789ABCDEFGHJKMNPQRSTUVWXYZ";
export const REFERRAL_CODE_LENGTH = 8;
export const REFERRAL_CODE_RE = new RegExp(`^[${ALPHABET}]{${REFERRAL_CODE_LENGTH}}$`);

export function newReferralCode(random: (n: number) => Uint8Array = (n) => crypto.getRandomValues(new Uint8Array(n))) {
  return [...random(REFERRAL_CODE_LENGTH)].map((b) => ALPHABET[b % ALPHABET.length]).join("");
}

/** What a member typed or the link carried, in the stored form; null when it can't be a code. */
export function normalizeReferralCode(raw: string | null | undefined) {
  const code = raw?.trim().toUpperCase() ?? "";
  return REFERRAL_CODE_RE.test(code) ? code : null;
}
