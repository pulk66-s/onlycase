/**
 * Declarative age gate on the public pages (`ageGate` flag, off by default): a visitor who is not signed in confirms they are
 * 18 or older before seeing creator content. Members are never asked: sign-up already requires the "adult" box.
 *
 * The answer is kept in a cookie (not localStorage) so that the server knows it: a visitor who already said yes gets the page
 * without the gate at all, with no flash of the gate before hydration. It is a functional cookie, exempt from consent.
 */
export const AGE_COOKIE = "oc_age";
const AGE_COOKIE_VALUE = "18";
/** One year, in seconds. */
export const AGE_COOKIE_MAX_AGE = 365 * 24 * 60 * 60;
/** Where a visitor who says they are under 18 is sent: a neutral page, outside the site. */
export const AGE_GATE_EXIT_URL = "https://www.google.com/";

/** True when the visitor already confirmed being 18 or older (value of the `oc_age` cookie). */
export const ageConfirmed = (cookieValue: string | undefined | null) => cookieValue === AGE_COOKIE_VALUE;

/** Whether the gate is shown: only when the flag is on, to a visitor who is not signed in and has not confirmed yet. */
export function needsAgeGate(input: { enabled: boolean; signedIn: boolean; cookieValue: string | undefined | null }) {
  return input.enabled && !input.signedIn && !ageConfirmed(input.cookieValue);
}

/** The `Set-Cookie`/`document.cookie` string that remembers the answer. */
export const ageCookie = (secure: boolean) =>
  `${AGE_COOKIE}=${AGE_COOKIE_VALUE}; Path=/; Max-Age=${AGE_COOKIE_MAX_AGE}; SameSite=Lax${secure ? "; Secure" : ""}`;
