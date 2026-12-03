"use client";

import { useCallback, useEffect, useState, type ReactNode } from "react";
import { App } from "./app";
import Link from "next/link";
import { useT } from "@/i18n/provider";
import { AuthScreen, type Notice } from "./auth";

const NOTICES: Record<string, Notice> = {
  "verified=1": { kind: "ok", text: "Email address confirmed ✓ You can now log in." },
  "error=invalid_link": { kind: "error", text: "This link is invalid or has expired. Request a new one by trying to log in." },
  "error=google_unavailable": { kind: "error", text: "Google sign-in is not configured." },
  "error=google_denied": { kind: "error", text: "Google sign-in cancelled." },
  "error=google_failed": { kind: "error", text: "Google sign-in failed. Please try again." },
  "error=access_not_granted": { kind: "error", text: "OnlyCase is in closed beta and this address hasn't been granted access yet. Request access first." },
  "error=google_consent": { kind: "error", text: "To create an account with Google, go through “Create an account” and tick both boxes." },
  "error=google_beta": { kind: "error", text: "OnlyCase is in private beta: ask for access first. Once approved, sign up with the same address." },
};

/**
 * Entry point: without a valid session (verified email), only the sign-in screen is accessible, followed by `landing`
 * (the public presentation of the site). `signedOut` comes from the server when the request carries no session cookie:
 * the sign-in screen and the landing are then part of the server HTML instead of appearing after a round trip.
 */
export function Root({ signedOut = false, landing }: { signedOut?: boolean; landing?: ReactNode }) {
  const [state, setState] = useState<"loading" | "anon" | "user">(signedOut ? "anon" : "loading");
  const [notice, setNotice] = useState<Notice | null>(null);
  const [termsOutdated, setTermsOutdated] = useState(false);
  const [resetToken, setResetToken] = useState<string | null>(null);
  const [signup, setSignup] = useState(false);
  const [inviteToken, setInviteToken] = useState<string | null>(null);
  /** Back from Google for an account with two-factor authentication (`?twofactor=1`): the code step. */
  const [twoFactor, setTwoFactor] = useState(false);
  /** Link of the new sign-in alert email (`?forgot=1`, flag loginAlerts): the forgotten-password form. */
  const [forgot, setForgot] = useState(false);
  /** Username of the member whose referral link the visitor came through. */
  const [referrer, setReferrer] = useState<string | null>(null);

  const check = useCallback(async () => {
    try {
      const res = await fetch("/api/me");
      setState(res.ok ? "user" : "anon");
      if (res.ok) setTermsOutdated(Boolean((await res.json()).termsOutdated));
    } catch { setState("anon"); }
  }, []);

  useEffect(() => {
    queueMicrotask(() => {
      const q = new URLSearchParams(window.location.search);
      const reset = q.get("reset");
      const invite = q.get("invite");
      const key = [...q.entries()].map(([k, v]) => `${k}=${v}`).find((kv) => NOTICES[kv]);
      const wantsSignup = q.get("signup") === "1"; // link of the "beta access granted" email
      const ref = q.get("ref");
      const secondFactor = q.get("twofactor") === "1";
      const wantsForgot = q.get("forgot") === "1";
      // Referral link: the server keeps the code in a cookie until the account is created, whichever way.
      if (ref) {
        // keepalive: a visitor who follows a link right away (Google sign-in, a legal page) must not cancel the cookie.
        fetch("/api/referrals/visit", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ code: ref }), keepalive: true })
          .then(async (r) => { if (r.ok) setReferrer((await r.json()).username); })
          .catch(() => {});
      }
      if (reset) setResetToken(reset);
      if (wantsSignup) setSignup(true);
      if (invite) setInviteToken(invite);
      if (key) setNotice(NOTICES[key]);
      if (secondFactor) setTwoFactor(true);
      if (wantsForgot) setForgot(true);
      if (reset || invite || key || wantsSignup || ref || secondFactor || wantsForgot) window.history.replaceState(null, "", "/");
      void check();
    });
    const onUnauth = () => setState("anon");
    window.addEventListener("oc-unauth", onUnauth);
    return () => window.removeEventListener("oc-unauth", onUnauth);
  }, [check]);

  async function logout() {
    await fetch("/api/auth/logout", { method: "POST" }).catch(() => {});
    setNotice({ kind: "ok", text: "You have been logged out." });
    setState("anon");
  }

  if (state === "loading") return <div className="auth-loading" aria-busy="true" />;
  if (state === "anon") return (
    <>
      <AuthScreen key={twoFactor ? "code" : "auth"} notice={notice} resetToken={resetToken} inviteToken={inviteToken} signup={signup} referrer={referrer} twoFactor={twoFactor} forgot={forgot} onLoggedIn={() => { setNotice(null); setInviteToken(null); setSignup(false); setTwoFactor(false); setForgot(false); setState("user"); }} onResetDone={() => setResetToken(null)} />
      {landing}
    </>
  );
  return (
    <>
      <App onLogout={logout} />
      {termsOutdated && <TermsGate onAccepted={() => setTermsOutdated(false)} onLogout={logout} />}
    </>
  );
}

/** Blocks the app until the user accepts the updated legal texts. */
function TermsGate({ onAccepted, onLogout }: { onAccepted: () => void; onLogout: () => void }) {
  const t = useT();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  async function accept() {
    setBusy(true);
    const res = await fetch("/api/me/terms", { method: "POST" }).catch(() => null);
    setBusy(false);
    if (res?.ok) onAccepted(); else setError(t("Something went wrong. Please try again."));
  }
  return (
    <div className="modal-back" role="dialog" aria-modal="true" aria-labelledby="terms-title">
      <div className="modal">
        <h3 id="terms-title">{t("Our terms have been updated")}</h3>
        <p>{t("Please review the")} <Link href="/legal/cgu" target="_blank">{t("Terms of Use")}</Link>{t(", the")} <Link href="/legal/cgv" target="_blank">{t("Terms of Sale")}</Link> {t("and the")} <Link href="/legal/confidentialite" target="_blank">{t("Privacy policy")}</Link> {t("and accept them to keep using OnlyCase.")}</p>
        {error && <p className="note" role="alert">{error}</p>}
        <div className="actions">
          <button className="btn" type="button" onClick={onLogout}>{t("Log out")}</button>
          <button className="btn btn-primary" type="button" disabled={busy} onClick={accept}>{t("I accept")}</button>
        </div>
      </div>
    </div>
  );
}
