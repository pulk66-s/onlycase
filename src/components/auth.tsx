"use client";

import Link from "next/link";
import { useEffect, useState, type FormEvent } from "react";
import { useT } from "@/i18n/provider";
import { useFlags } from "./flags";
import { LocaleSwitcher } from "./locale-switcher";
import { api } from "./types";

export type Notice = { kind: "ok" | "error"; text: string };
type Mode = "login" | "register" | "forgot" | "reset" | "sent";

export function AuthScreen({ notice, resetToken, onLoggedIn, onResetDone }: {
  notice: Notice | null; resetToken: string | null; onLoggedIn: () => void; onResetDone: () => void;
}) {
  const t = useT();
  const flags = useFlags();
  const [chosenMode, setMode] = useState<Mode>(resetToken ? "reset" : "login");
  /** With sign-ups switched off, the registration form is never shown (even if it was already open). */
  const mode: Mode = !flags.signups && chosenMode === "register" ? "login" : chosenMode;
  const [email, setEmail] = useState("");
  const [username, setUsername] = useState("");
  const [password, setPassword] = useState("");
  const [terms, setTerms] = useState(false);
  const [adult, setAdult] = useState(false);
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<Notice | null>(notice);
  const [unverified, setUnverified] = useState(false);
  const [google, setGoogle] = useState(false);
  const [devMail, setDevMail] = useState(false);

  useEffect(() => {
    fetch("/api/auth/config").then((r) => r.json()).then((c) => { setGoogle(Boolean(c.google)); setDevMail(Boolean(c.devMail)); }).catch(() => {});
  }, []);
  useEffect(() => { queueMicrotask(() => { if (resetToken) setMode("reset"); if (notice) setMsg(notice); }); }, [resetToken, notice]);

  const post = (url: string, body: unknown) => api(url, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
  const go = (m: Mode) => { setMode(m); setMsg(null); setUnverified(false); };

  async function run(fn: () => Promise<void>) {
    setBusy(true); setMsg(null);
    try { await fn(); } catch (e) {
      const text = (e as Error).message;
      setUnverified((e as { code?: string }).code === "EMAIL_NOT_VERIFIED");
      setMsg({ kind: "error", text });
    } finally { setBusy(false); }
  }

  const submit = (e: FormEvent) => {
    e.preventDefault();
    void run(async () => {
      if (mode === "login") { await post("/api/auth/login", { email, password }); onLoggedIn(); }
      else if (mode === "register") { await post("/api/auth/register", { email, username, password, acceptTerms: terms, adult }); setPassword(""); go("sent"); }
      else if (mode === "forgot") { await post("/api/auth/forgot-password", { email }); setMsg({ kind: "ok", text: "If an account exists for this address, a reset link has just been sent." }); }
      else if (mode === "reset") { await post("/api/auth/reset-password", { token: resetToken, password }); onResetDone(); setPassword(""); setMode("login"); setMsg({ kind: "ok", text: "Password changed ✓ Please log in." }); }
    });
  };
  async function openDevLink() {
    const r = await fetch(`/api/auth/dev-mail?email=${encodeURIComponent(email)}`).then((x) => x.json()).catch(() => null);
    if (r?.link) window.location.href = r.link;
    else setMsg({ kind: "error", text: "No link found for this address (account already verified or unknown)." });
  }
  const bypass = () => run(async () => { await post("/api/auth/dev-bypass", {}); onLoggedIn(); });
  const devButton = devMail && (
    <button type="button" className="btn btn-gold btn-sm" onClick={openDevLink}>{t("🛠 Dev mode: open the link directly")}</button>
  );
  const resend = () => run(async () => { await post("/api/auth/resend-verification", { email }); setMsg({ kind: "ok", text: "New link sent. Remember to check your spam folder." }); });

  if (mode === "sent") {
    return (
      <Shell>
        <div className="auth-icon">✉️</div>
        <h1>{t("Check your inbox")}</h1>
        <p className="auth-lead">{t("We sent a confirmation link to")} <b>{email}</b>. {t("Your account will be active as soon as you open it (valid for 24 h).")}</p>
        {msg && <p className={`auth-msg ${msg.kind}`} role="status">{t(msg.text)}</p>}
        {devButton}
        <button className="btn btn-outline" disabled={busy} onClick={resend}>{t("Resend the link")}</button>
        <button className="auth-link" onClick={() => go("login")}>{t("← Back to log in")}</button>
      </Shell>
    );
  }

  const title = t({ login: "Log in", register: "Create an account", forgot: "Forgot password", reset: "New password" }[mode]);
  const canGoogle = google && (mode === "login" || (mode === "register" && terms && adult));

  return (
    <Shell>
      <h1>{title}</h1>
      {(mode === "login" || mode === "register") && (
        <div className="auth-tabs" role="tablist">
          <button role="tab" aria-selected={mode === "login"} className={mode === "login" ? "on" : ""} onClick={() => go("login")}>{t("Log in")}</button>
          {flags.signups && <button role="tab" aria-selected={mode === "register"} className={mode === "register" ? "on" : ""} onClick={() => go("register")}>{t("Sign up")}</button>}
        </div>
      )}
      {msg && <p className={`auth-msg ${msg.kind}`} role="alert">{t(msg.text)}{unverified && <> <button className="auth-link inline" onClick={resend} disabled={busy || !email}>{t("Resend the link")}</button></>}</p>}

      <form onSubmit={submit} className="auth-form">
        {mode !== "reset" && (
          <label>{t("Email address")}<input type="email" required autoComplete="email" value={email} onChange={(e) => setEmail(e.target.value)} /></label>
        )}
        {mode === "register" && (
          <label>{t("Username")}<input type="text" required minLength={3} maxLength={20} pattern="[A-Za-z0-9_]{3,20}" autoComplete="username" value={username} onChange={(e) => setUsername(e.target.value)} /><small>{t("3 to 20 characters: letters, numbers or _")}</small></label>
        )}
        {mode !== "forgot" && (
          <label>{mode === "reset" ? t("New password") : t("Password")}
            <input type="password" required minLength={mode === "login" ? 1 : 10} autoComplete={mode === "login" ? "current-password" : "new-password"} value={password} onChange={(e) => setPassword(e.target.value)} />
            {mode !== "login" && <small>{t("At least 10 characters")}</small>}
          </label>
        )}
        {mode === "register" && (
          <div className="auth-checks">
            <label className="check"><input type="checkbox" checked={adult} onChange={(e) => setAdult(e.target.checked)} /><span>{t("I certify that I am 18 or older.")}</span></label>
            <label className="check"><input type="checkbox" checked={terms} onChange={(e) => setTerms(e.target.checked)} /><span>{t("I accept the")} <Link href="/legal/cgu" target="_blank">{t("terms of use")}</Link>{t(", the")} <Link href="/legal/cgv" target="_blank">{t("terms of sale")}</Link> {t("and the")} <Link href="/legal/confidentialite" target="_blank">{t("privacy policy")}</Link>.</span></label>
          </div>
        )}
        {mode === "forgot" && msg?.kind === "ok" && devButton}
        <button className="btn btn-primary" type="submit" disabled={busy || (mode === "register" && !(terms && adult))}>
          {busy ? "…" : t({ login: "Log in", register: "Create my account", forgot: "Send the link", reset: "Change password" }[mode])}
        </button>
      </form>

      {(mode === "login" || mode === "register") && (
        <>
          <div className="auth-or"><span>{t("or")}</span></div>
          {google ? (
            <a className={`btn btn-google${canGoogle ? "" : " disabled"}`} aria-disabled={!canGoogle}
              href={canGoogle ? `/api/auth/google${mode === "register" ? "?consent=1" : ""}` : undefined}>
              <GoogleLogo /> {mode === "register" ? t("Sign up with Google") : t("Continue with Google")}
            </a>
          ) : (
            <p className="note center">{t("Google sign-in unavailable (not configured).")}</p>
          )}
          {mode === "register" && google && !(terms && adult) && <p className="note center">{t("Tick both boxes to use Google.")}</p>}
        </>
      )}

      {devMail && (mode === "login" || mode === "register") && (
        <button type="button" className="btn btn-gold btn-sm" disabled={busy} onClick={bypass}>{t("🛠 Dev mode: create an instant test account")}</button>
      )}

      <div className="auth-foot">
        {mode === "login" && <button className="auth-link" onClick={() => go("forgot")}>{t("Forgot your password?")}</button>}
        {(mode === "forgot" || mode === "reset") && <button className="auth-link" onClick={() => go("login")}>{t("← Back to log in")}</button>}
      </div>
    </Shell>
  );
}

function Shell({ children }: { children: React.ReactNode }) {
  const t = useT();
  return (
    <div className="auth">
      <div className="auth-locale"><LocaleSwitcher /></div>
      <aside className="auth-brand desktop-only">
        <div className="logo">Only<b>Case</b></div>
        <h2>{t("Open a case.")}<br />{t("Collect the photo.")}</h2>
        <ul>
          <li><b>{t("Creators")}</b><span>{t("Each one publishes their collections and sets their own rarities and prices.")}</span></li>
          <li><b>{t("Verifiable draws")}</b><span>{t("Results are provable: seed published before, revealed after.")}</span></li>
          <li><b>{t("Useful duplicates")}</b><span>{t("They turn into shards ✦ to craft free case openings.")}</span></li>
        </ul>
        <p className="note">{t("Adults only · Adjustable spending limit · Responsible gaming")}</p>
      </aside>
      <div className="auth-card">
        <div className="logo center mobile-only">Only<b>Case</b></div>
        <div className="auth-body">{children}</div>
        <p className="auth-legal"><b>18+</b> {t("Adults-only content")} · <Link href="/legal/mentions-legales">{t("Legal notice")}</Link> · <Link href="/legal/jeu-responsable">{t("Responsible gaming")}</Link></p>
      </div>
    </div>
  );
}

const GoogleLogo = () => (
  <svg width="18" height="18" viewBox="0 0 48 48" aria-hidden="true">
    <path fill="#EA4335" d="M24 9.5c3.5 0 6.6 1.2 9.1 3.6l6.8-6.8C35.8 2.4 30.3 0 24 0 14.6 0 6.5 5.4 2.6 13.2l7.9 6.1C12.4 13.6 17.7 9.5 24 9.5z" />
    <path fill="#4285F4" d="M46.5 24.5c0-1.6-.1-3.1-.4-4.5H24v9h12.7c-.6 3-2.3 5.5-4.8 7.2l7.5 5.8c4.4-4.1 7.1-10.1 7.1-17.5z" />
    <path fill="#FBBC05" d="M10.5 28.7a14.5 14.5 0 0 1 0-9.4l-7.9-6.1a24 24 0 0 0 0 21.6l7.9-6.1z" />
    <path fill="#34A853" d="M24 48c6.5 0 11.9-2.1 15.9-5.8l-7.5-5.8c-2.1 1.4-4.8 2.3-8.4 2.3-6.3 0-11.6-4.1-13.5-9.8l-7.9 6.1C6.5 42.6 14.6 48 24 48z" />
  </svg>
);
