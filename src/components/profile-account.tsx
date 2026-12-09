"use client";

import { useCallback, useEffect, useState, type FormEvent, type ReactNode } from "react";
import { useT } from "@/i18n/provider";
import { useFlags } from "./flags";
import { LocaleSwitcher } from "./locale-switcher";
import { api, type Profile } from "./types";

const json = (method: string, body: unknown): RequestInit => ({ method, headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });

const ICONS = {
  user: "M12 12a4 4 0 1 0 0-8 4 4 0 0 0 0 8zM4 21c0-4 3.6-7 8-7s8 3 8 7",
  mail: "M3 6h18v12H3zM3 7l9 6 9-6",
  lock: "M6 11h12v9H6zM8 11V8a4 4 0 0 1 8 0v3",
  globe: "M12 3a9 9 0 1 0 0 18 9 9 0 0 0 0-18zM3 12h18M12 3c2.5 2.5 3.5 5.5 3.5 9s-1 6.5-3.5 9c-2.5-2.5-3.5-5.5-3.5-9s1-6.5 3.5-9z",
  bell: "M6 16V11a6 6 0 0 1 12 0v5l2 2H4zM10 21h4",
  shield: "M12 3 4 6v6c0 5 3.5 8 8 9 4.5-1 8-4 8-9V6zM9 12l2 2 4-4",
};

/** One line of the settings list: icon, title + current value, action on the right, optional panel that unfolds underneath. */
function Row({ icon, title, value, action, children }: { icon: keyof typeof ICONS; title: string; value: ReactNode; action?: ReactNode; children?: ReactNode }) {
  return (
    <div className="set-row">
      <span className="set-ico" aria-hidden><svg className="i" viewBox="0 0 24 24"><path d={ICONS[icon]} /></svg></span>
      <div className="set-text"><b>{title}</b><span>{value}</span></div>
      {action && <div className="set-action">{action}</div>}
      {children && <div className="set-panel">{children}</div>}
    </div>
  );
}

/** Account settings: username, email, password, language and email notifications. */
export function AccountSection({ p, toast, onChanged }: { p: Profile; toast: (m: string) => void; onChanged: () => Promise<void> }) {
  const t = useT();
  const flags = useFlags();
  const [open, setOpen] = useState<"username" | "password" | null>(null);
  const [username, setUsername] = useState(p.username);
  const [current, setCurrent] = useState("");
  const [password, setPassword] = useState("");
  const [busy, setBusy] = useState(false);
  const toggle = (k: "username" | "password") => { setOpen((o) => (o === k ? null : k)); setUsername(p.username); setCurrent(""); setPassword(""); };

  async function saveUsername(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    try {
      await api("/api/me/username", json("PUT", { username: username.trim() }));
      toast(t("Username updated ✓"));
      setOpen(null);
      await onChanged();
    } catch (err) { toast((err as Error).message); }
    setBusy(false);
  }

  async function savePassword(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    try {
      await api("/api/me/password", json("PUT", { current: current || undefined, password }));
      toast(t("Password updated ✓ Your other devices were signed out."));
      setOpen(null); setCurrent(""); setPassword("");
      await onChanged();
    } catch (err) { toast((err as Error).message); }
    setBusy(false);
  }

  async function toggleAlerts(enabled: boolean) {
    try {
      await api("/api/me/alerts", json("PUT", { enabled }));
      await onChanged();
    } catch (err) { toast((err as Error).message); }
  }

  async function toggleNewsletter(enabled: boolean) {
    try {
      await api("/api/me/newsletter", json("PUT", { enabled }));
      await onChanged();
    } catch (err) { toast((err as Error).message); }
  }

  const newName = username.trim();
  return (
    <section className="section wide" id="account">
      <h2>{t("Account settings")}</h2>
      <div className="set-card">
        <Row icon="user" title={t("Username")} value={`@${p.username}`}
          action={<button type="button" className="btn btn-outline btn-sm" aria-expanded={open === "username"} onClick={() => toggle("username")}>{open === "username" ? t("Cancel") : t("Edit")}</button>}>
          {open === "username" && (
            <form onSubmit={saveUsername} className="set-form">
              <input type="text" autoFocus value={username} onChange={(e) => setUsername(e.target.value)} maxLength={20} autoComplete="username" aria-label={t("Username")} />
              <button className="btn btn-primary btn-sm" disabled={busy || newName === p.username || !/^[a-zA-Z0-9_]{3,20}$/.test(newName)}>{t("Save")}</button>
              <small>{t("3 to 20 characters: letters, numbers or _")}</small>
            </form>
          )}
        </Row>

        <Row icon="mail" title={t("Email address")} value={p.email}
          action={<span className={`status ${p.emailVerifiedAt ? "ok" : "ko"}`}>{p.emailVerifiedAt ? t("✓ Email verified") : t("Email not verified")}</span>} />

        <Row icon="lock" title={t("Password")} value={p.hasPassword ? "••••••••••" : t("Not set: you sign in with Google")}
          action={<button type="button" className="btn btn-outline btn-sm" aria-expanded={open === "password"} onClick={() => toggle("password")}>{open === "password" ? t("Cancel") : p.hasPassword ? t("Change") : t("Add")}</button>}>
          {open === "password" && (
            <form onSubmit={savePassword} className="set-form stack">
              {p.hasPassword && <input type="password" autoFocus value={current} onChange={(e) => setCurrent(e.target.value)} placeholder={t("Current password")} autoComplete="current-password" aria-label={t("Current password")} />}
              <input type="password" autoFocus={!p.hasPassword} value={password} onChange={(e) => setPassword(e.target.value)} placeholder={t("New password")} autoComplete="new-password" aria-label={t("New password")} />
              <div className="set-form-foot">
                <small>{t("At least 10 characters")}</small>
                <button className="btn btn-primary btn-sm" disabled={busy || password.length < 10 || (p.hasPassword && !current)}>{t("Save")}</button>
              </div>
            </form>
          )}
        </Row>

        {flags.twoFactor && <TwoFactorRow toast={toast} hasPassword={p.hasPassword} />}

        <Row icon="globe" title={t("Language")} value={t("Also the language of the emails we send you.")} action={<LocaleSwitcher />} />

        <Row icon="bell" title={t("Email notifications")} value={t("Email me when I get close to my limit, or spend a lot without one.")}
          action={
            <label className="switch">
              <input type="checkbox" role="switch" checked={p.spendAlertEmails} onChange={(e) => void toggleAlerts(e.target.checked)} aria-label={t("Email notifications")} />
              <i aria-hidden />
            </label>
          } />

        {flags.newsletter && (
          <Row icon="bell" title={t("Weekly newsletter")} value={t("Once a week, the new features and fixes of OnlyCase.")}
            action={
              <label className="switch">
                <input type="checkbox" role="switch" checked={p.newsletter} onChange={(e) => void toggleNewsletter(e.target.checked)} aria-label={t("Weekly newsletter")} />
                <i aria-hidden />
              </label>
            } />
        )}
      </div>
      <p className="note">{t("Account emails (verification, password reset, invoices) are always sent.")}</p>
    </section>
  );
}

type TwoFactorStatus = { enabled: boolean; recoveryCodesLeft: number; available: boolean; required: boolean };

/**
 * Two-factor authentication (flag twoFactor): set up with an authenticator app (link or key typed by hand), confirmed by a
 * first code, which shows the 10 recovery codes once; turned off with a current code. Moderators must have it on.
 */
function TwoFactorRow({ toast, hasPassword }: { toast: (m: string) => void; hasPassword: boolean }) {
  const t = useT();
  const [status, setStatus] = useState<TwoFactorStatus | null>(null);
  // Turning it on or off asks for the password again (an account without one: a recent sign-in, checked by the server).
  const [asking, setAsking] = useState(false);
  const [password, setPassword] = useState("");
  const [setup, setSetup] = useState<{ secret: string; uri: string } | null>(null);
  const [codes, setCodes] = useState<string[] | null>(null);
  const [disabling, setDisabling] = useState(false);
  const [code, setCode] = useState("");
  const [busy, setBusy] = useState(false);
  const load = useCallback(() => { api<TwoFactorStatus>("/api/me/two-factor").then(setStatus).catch(() => setStatus(null)); }, []);
  useEffect(() => { queueMicrotask(load); }, [load]);

  async function act(fn: () => Promise<void>) {
    setBusy(true);
    try { await fn(); } catch (err) { toast((err as Error).message); }
    setBusy(false);
  }
  const proof = hasPassword ? { password } : {};
  const start = () => act(async () => {
    setSetup(await api<{ secret: string; uri: string }>("/api/me/two-factor/setup", json("POST", proof)));
    setAsking(false); setCode(""); setDisabling(false);
  });
  const cancel = () => { setSetup(null); setAsking(false); setPassword(""); };
  const confirm = (e: FormEvent) => {
    e.preventDefault();
    void act(async () => {
      const r = await api<{ recoveryCodes: string[] }>("/api/me/two-factor/enable", json("POST", { code, ...proof }));
      setSetup(null); setCode(""); setPassword(""); setCodes(r.recoveryCodes);
      toast(t("Two-factor authentication is on ✓"));
      load();
    });
  };
  const disable = (e: FormEvent) => {
    e.preventDefault();
    void act(async () => {
      await api("/api/me/two-factor/disable", json("POST", { code, ...proof }));
      setDisabling(false); setCode(""); setPassword("");
      toast(t("Two-factor authentication is off."));
      load();
    });
  };
  if (!status) return null;
  const value = status.enabled
    ? t.plural(status.recoveryCodesLeft, { one: "On · {n} recovery code left", other: "On · {n} recovery codes left" })
    : !status.available ? t("Not available yet: the server has no encryption key for it.")
    : status.required ? t("Off: required to use the moderation tools.")
    : t("Off: add a code from an authenticator app to your sign-in.");
  const action = codes ? undefined : status.enabled
    ? <button type="button" className="btn btn-outline btn-sm" aria-expanded={disabling} onClick={() => { setDisabling((d) => !d); setCode(""); setPassword(""); }}>{disabling ? t("Cancel") : t("Turn off")}</button>
    : status.available ? <button type="button" className="btn btn-outline btn-sm" aria-expanded={setup !== null || asking} disabled={busy} onClick={() => (setup || asking ? cancel() : hasPassword ? setAsking(true) : void start())}>{setup || asking ? t("Cancel") : t("Turn on")}</button>
    : undefined;
  const digits = code.replace(/\s/g, "");
  const passwordInput = (autoFocus: boolean) => hasPassword && (
    <input type="password" autoFocus={autoFocus} value={password} onChange={(e) => setPassword(e.target.value)} placeholder={t("Current password")} autoComplete="current-password" aria-label={t("Current password")} />
  );
  return (
    <Row icon="shield" title={t("Two-factor authentication")} value={value} action={action}>
      {asking && !setup && (
        <form onSubmit={(e) => { e.preventDefault(); void start(); }} className="set-form">
          {passwordInput(true)}
          <button className="btn btn-primary btn-sm" disabled={busy || !password}>{t("Continue")}</button>
        </form>
      )}
      {setup && (
        <form onSubmit={confirm} className="set-form stack">
          <small>{t("Add OnlyCase to your authenticator app (Google Authenticator, Aegis, 1Password…): open the link on this device, or type the key by hand.")}</small>
          <a className="btn btn-outline btn-sm" href={setup.uri}>{t("Open in my authenticator app")}</a>
          <code className="twofa-secret" aria-label={t("Setup key")}>{setup.secret.match(/.{1,4}/g)?.join(" ")}</code>
          <input type="text" inputMode="numeric" autoComplete="one-time-code" maxLength={8} value={code} onChange={(e) => setCode(e.target.value)} placeholder={t("6-digit code")} aria-label={t("6-digit code")} />
          <div className="set-form-foot">
            <small>{t("Then enter the code the app shows to confirm.")}</small>
            <button className="btn btn-primary btn-sm" disabled={busy || !/^\d{6}$/.test(digits)}>{t("Confirm")}</button>
          </div>
        </form>
      )}
      {disabling && (
        <form onSubmit={disable} className="set-form">
          <input type="text" autoFocus autoComplete="one-time-code" maxLength={40} value={code} onChange={(e) => setCode(e.target.value)} placeholder={t("Code or recovery code")} aria-label={t("Code or recovery code")} />
          {passwordInput(false)}
          <button className="btn btn-primary btn-sm" disabled={busy || !code.trim() || (hasPassword && !password)}>{t("Turn off")}</button>
        </form>
      )}
      {codes && (
        <div className="set-form stack" role="region" aria-label={t("Recovery codes")}>
          <small>{t("Save these recovery codes now: each one signs you in once if you lose your phone. They won't be shown again.")}</small>
          <ul className="twofa-codes">{codes.map((c) => <li key={c}><code>{c}</code></li>)}</ul>
          <div className="set-form-foot">
            <button type="button" className="btn btn-outline btn-sm" onClick={() => void navigator.clipboard?.writeText(codes.join("\n")).then(() => toast(t("Copied ✓")), () => {})}>{t("Copy")}</button>
            <button type="button" className="btn btn-primary btn-sm" onClick={() => setCodes(null)}>{t("I saved them")}</button>
          </div>
        </div>
      )}
    </Row>
  );
}
