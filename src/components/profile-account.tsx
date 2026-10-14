"use client";

import { useState, type FormEvent, type ReactNode } from "react";
import { useT } from "@/i18n/provider";
import { LocaleSwitcher } from "./locale-switcher";
import { api, type Profile } from "./types";

const json = (method: string, body: unknown): RequestInit => ({ method, headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });

const ICONS = {
  user: "M12 12a4 4 0 1 0 0-8 4 4 0 0 0 0 8zM4 21c0-4 3.6-7 8-7s8 3 8 7",
  mail: "M3 6h18v12H3zM3 7l9 6 9-6",
  lock: "M6 11h12v9H6zM8 11V8a4 4 0 0 1 8 0v3",
  globe: "M12 3a9 9 0 1 0 0 18 9 9 0 0 0 0-18zM3 12h18M12 3c2.5 2.5 3.5 5.5 3.5 9s-1 6.5-3.5 9c-2.5-2.5-3.5-5.5-3.5-9s1-6.5 3.5-9z",
  bell: "M6 16V11a6 6 0 0 1 12 0v5l2 2H4zM10 21h4",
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

        <Row icon="globe" title={t("Language")} value={t("Also the language of the emails we send you.")} action={<LocaleSwitcher />} />

        <Row icon="bell" title={t("Email notifications")} value={t("Email me when I get close to my limit, or spend a lot without one.")}
          action={
            <label className="switch">
              <input type="checkbox" role="switch" checked={p.spendAlertEmails} onChange={(e) => void toggleAlerts(e.target.checked)} aria-label={t("Email notifications")} />
              <i aria-hidden />
            </label>
          } />
      </div>
      <p className="note">{t("Account emails (verification, password reset, invoices) are always sent.")}</p>
    </section>
  );
}
