"use client";

import Link from "next/link";
import { useCallback, useEffect, useMemo, useState, type CSSProperties } from "react";
import { useLocale, useT } from "@/i18n/provider";
import { api, eur, LEVEL_COLORS, LEVEL_NAMES, type HistoryItem, type Profile } from "./types";

export function ProfileView({ toast, onChanged, onLogout }: { toast: (m: string) => void; onChanged: () => Promise<void>; onLogout: () => void }) {
  const t = useT();
  const locale = useLocale();
  const dateFmt = useMemo(() => new Intl.DateTimeFormat(locale, { day: "2-digit", month: "short", hour: "2-digit", minute: "2-digit" }), [locale]);
  const [p, setP] = useState<Profile | null>(null);
  const [history, setHistory] = useState<HistoryItem[]>([]);
  const [limit, setLimit] = useState("");
  const [invoices, setInvoices] = useState<{ id: string; number: string; issuedAt: string; totalCents: number; description: string }[]>([]);
  const [excludeDays, setExcludeDays] = useState<number | null>(null);
  const [deleting, setDeleting] = useState(false);
  const [delPassword, setDelPassword] = useState("");
  const [delBusy, setDelBusy] = useState(false);

  const load = useCallback(async () => {
    try {
      const [me, h] = await Promise.all([api<Profile>("/api/me"), api<{ openings: HistoryItem[] }>("/api/me/history")]);
      setP(me); setHistory(h.openings);
      api<{ invoices: typeof invoices }>("/api/me/invoices").then((r) => setInvoices(r.invoices)).catch(() => {});
      setLimit(me.weeklySpendLimitCents != null ? String(me.weeklySpendLimitCents / 100) : "");
    } catch (e) { toast((e as Error).message); }
  }, [toast]);
  useEffect(() => { queueMicrotask(() => void load()); }, [load]);

  async function toggleAlerts(enabled: boolean) {
    try {
      await api("/api/me/alerts", { method: "PUT", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ enabled }) });
      await load();
    } catch (e) { toast((e as Error).message); }
  }

  async function confirmExclusion() {
    if (excludeDays === null) return;
    try {
      await api("/api/me/self-exclusion", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ days: excludeDays }) });
      toast(t("Self-exclusion activated."));
      setExcludeDays(null);
      await load(); await onChanged();
    } catch (e) { toast((e as Error).message); }
  }

  async function deleteAccount() {
    setDelBusy(true);
    try {
      await api("/api/me/delete", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ password: delPassword || undefined }) });
      onLogout();
    } catch (e) { toast((e as Error).message); setDelBusy(false); }
  }

  async function saveLimit(euros: number) {
    try {
      const r = await api<{ pendingLimit: { cents: number; effectiveAt: string } | null }>("/api/me/limit", { method: "PUT", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ weeklySpendLimitCents: Math.round(euros * 100) }) });
      toast(r.pendingLimit ? t("Increase to {amount} scheduled for {date} ✓", { amount: eur(r.pendingLimit.cents), date: dateFmt.format(new Date(r.pendingLimit.effectiveAt)) }) : t("Limit set to {amount} per week ✓", { amount: eur(Math.round(euros * 100)) }));
      await load(); await onChanged();
    } catch (e) { toast((e as Error).message); }
  }

  if (!p) return <p className="section note">{t("Loading…")}</p>;
  const s = p.stats;
  const maxCount = Math.max(1, ...s.countsByLevel);
  const lim = p.weeklySpendLimitCents;
  const presets = [10, 25, 50, 100].filter((v) => lim == null || v * 100 <= lim);

  return (
    <div className="page-grid">
      <section className="section profile-head wide">
        <div className="avatar">{p.username.slice(0, 2).toUpperCase()}</div>
        <div>
          <h1>@{p.username}</h1>
          <p className="note">{p.email} · {t("member since {date}", { date: new Date(p.memberSince).toLocaleDateString(locale, { day: "numeric", month: "long", year: "numeric" }) })}</p>
          <span className={`status ${p.emailVerifiedAt ? "ok" : "ko"}`}>{p.emailVerifiedAt ? t("✓ Email verified") : t("Email not verified")}</span>{" "}
          <span className={`status ${p.ageVerifiedAt ? "ok" : "ko"}`}>{p.ageVerifiedAt ? t("✓ Age verified") : t("Age not verified")}</span>
          <p className="note">{t("Sign-in: {methods}", { methods: [p.hasPassword && t("email + password"), p.googleLinked && "Google"].filter(Boolean).join(" · ") })}</p>
        </div>
      </section>

      <section className="section wide">
        <div className="kpis">
          <div className="kpi"><b>{s.openings}</b><span>{s.openings === 1 ? t("opening") : t("openings")}</span></div>
          <div className="kpi"><b>{s.distinctPhotos}</b><span>{s.distinctPhotos === 1 ? t("unique photo") : t("unique photos")}</span></div>
          <div className="kpi"><b className="shards">✦ {s.shards}</b><span>{t("shards")}</span></div>
          <div className="kpi"><b>{eur(s.totalSpentCents)}</b><span>{t("spent in total")}</span></div>
          <div className="kpi"><b>{s.completedSeries}</b><span>{t("series completed")}</span></div>
          <div className="kpi"><b style={s.bestRarity ? ({ color: s.bestRarity.color } as CSSProperties) : undefined}>{s.bestRarity ? s.bestRarity.label : "–"}</b><span>{t("best pull")}</span></div>
        </div>
      </section>

      <section className="section">
        <h2>{t("Your pulls by rarity rank")}</h2>
        <p className="sub">{t("Each collection has its own rarities: they are ranked here from most common to rarest.")}</p>
        <div className="rates">
          {LEVEL_NAMES.map((name, lvl) => (
            <div key={name} className="rate-row simple" style={{ "--c": LEVEL_COLORS[lvl] } as CSSProperties}>
              <span className="rname"><i className="dot" />{t(name)}</span>
              <div className="rbar"><i style={{ width: `${(s.countsByLevel[lvl] / maxCount) * 100}%` }} /></div>
              <b>{s.countsByLevel[lvl]}</b>
            </div>
          ))}
        </div>
      </section>

      <section className="section" id="limite">
        <h2>{t("My spending limit")}</h2>
        <p className="sub">{t("Over a rolling 7 days. You can lower it at any time, with immediate effect. A raise only applies after a 48-hour reflection delay.")}</p>
        <div className="kv"><span>{t("Spent over 7 days")}</span><b>{eur(p.weeklySpentCents)}{lim != null && ` / ${eur(lim)}`}</b></div>
        {p.pendingLimit && <p className="note">{t("Increase to {amount} takes effect on {date}. Setting a lower amount cancels it.", { amount: eur(p.pendingLimit.cents), date: dateFmt.format(new Date(p.pendingLimit.effectiveAt)) })}</p>}
        {lim == null && <p className="note">{t("No limit set yet: you can set one below.")}</p>}
        {lim != null && <div className="bar"><i style={{ width: `${Math.min(100, (p.weeklySpentCents / Math.max(1, lim)) * 100)}%` }} /></div>}
        <div className="row">
          <input type="number" inputMode="decimal" min={0} max={p.maxWeeklyLimitCents / 100} step={1} value={limit} onChange={(e) => setLimit(e.target.value)} placeholder={t("Amount in €")} aria-label={t("Weekly limit in euros")} />
          <button className="btn btn-outline btn-sm" disabled={limit === ""} onClick={() => saveLimit(Number(limit))}>{t("Set")}</button>
        </div>
        <label className="check"><input type="checkbox" checked={p.spendAlertEmails} onChange={(e) => void toggleAlerts(e.target.checked)} /><span>{t("Email me when I get close to my limit, or spend a lot without one.")}</span></label>
        <div className="filters">
          {presets.map((v) => <button key={v} className="fchip" onClick={() => saveLimit(v)}>€{v}</button>)}
          <button className="fchip" onClick={() => saveLimit(0)}>{t("Pause (€0)")}</button>
        </div>
        <p className="note">{t("Need help?")} <Link href="/legal/jeu-responsable">{t("Responsible gaming")}</Link> · Joueurs Info Service 09 74 75 13 13.</p>
      </section>

      <section className="section">
        <h2>{t("History")}</h2>
        <p className="sub">{t("Your last 50 openings.")}</p>
        {history.length === 0 && <p className="note">{t("No openings yet.")}</p>}
        <ul className="history">
          {history.map((h) => (
            <li key={h.id} style={{ "--c": h.rarity.color } as CSSProperties}>
              <i className="dot" />
              <span className="t"><b>#{h.photo.number}</b> {h.photo.title} <small>· {h.rarity.label}{h.bundle === 10 ? " · ×10" : ""}</small></span>
              <span className={`pill ${h.isNew ? "new" : "dup"}`}>{h.isNew ? t("NEW") : `+${h.shardsGained} ✦`}</span>
              <time>{dateFmt.format(new Date(h.at))}</time>
            </li>
          ))}
        </ul>
      </section>

      <section className="section" id="invoices">
        <h2>{t("My invoices")}</h2>
        {invoices.length === 0 ? <p className="note">{t("No invoice yet: one is issued for each paid purchase.")}</p> : (
          <ul className="history">
            {invoices.map((inv) => (
              <li key={inv.id}>
                <span className="t"><b>{inv.number}</b> <small>· {inv.description}</small></span>
                <span>{eur(inv.totalCents)}</span>
                <time>{dateFmt.format(new Date(inv.issuedAt))}</time>
                <a className="btn btn-outline btn-sm" href={`/api/me/invoices/${inv.id}`} target="_blank" rel="noreferrer">{t("View")}</a>
                <a className="btn btn-outline btn-sm" href={`/api/me/invoices/${inv.id}?download=1`} download>{t("Download")}</a>
              </li>
            ))}
          </ul>
        )}
      </section>

      <section className="section" id="exclusion">
        <h2>{t("Self-exclusion")}</h2>
        {p.selfExcludedUntil ? (
          <p className="note warn">{t("You are excluded until {date}: you cannot buy or craft cases. This cannot be lifted early; you can extend it.", { date: new Date(p.selfExcludedUntil).toLocaleDateString(locale) })}</p>
        ) : (
          <p className="sub">{t("Need a break? Block purchases and crafts for a period you choose. It cannot be lifted before it ends.")}</p>
        )}
        <div className="filters">
          {[7, 30, 90, 180].map((d) => <button key={d} className="fchip" onClick={() => setExcludeDays(d)}>{t("{d} days", { d })}</button>)}
        </div>
      </section>

      <section className="section">
        <h2>{t("My data and account")}</h2>
        <div className="row">
          <a className="btn btn-outline btn-sm" href="/api/me/export" download>{t("Download my data")}</a>
          <button className="btn btn-outline btn-sm" onClick={onLogout}>{t("Log out")}</button>
          <button className="btn btn-outline btn-sm danger" onClick={() => { setDelPassword(""); setDeleting(true); }}>{t("Delete my account")}</button>
        </div>
        <p className="note">
          {t("Export in JSON format (profile, purchases, draws, collection, messages, fairness seeds, creator data). Deleting your account is immediate and irreversible; billing and draw-log records we are required to keep are anonymised. See the")} <Link href="/legal/confidentialite">{t("privacy policy")}</Link>.
        </p>
      </section>
      {excludeDays !== null && (
        <div className="modal-back" onClick={() => setExcludeDays(null)}>
          <div className="modal" role="alertdialog" aria-modal="true" aria-labelledby="excl-title" onClick={(e) => e.stopPropagation()}>
            <h3 id="excl-title">{t("Exclude yourself for {d} days?", { d: excludeDays })}</h3>
            <p className="note">{t("You will not be able to buy or craft cases until the end of this period, and you will not be able to cancel it.")}</p>
            <div className="actions">
              <button className="btn btn-ghost" autoFocus onClick={() => setExcludeDays(null)}>{t("Cancel")}</button>
              <button className="btn btn-primary danger" onClick={() => void confirmExclusion()}>{t("Exclude me")}</button>
            </div>
          </div>
        </div>
      )}
      {deleting && (
        <div className="modal-back" onClick={() => !delBusy && setDeleting(false)}>
          <div className="modal" role="alertdialog" aria-modal="true" aria-labelledby="del-title" onClick={(e) => e.stopPropagation()}>
            <h3 id="del-title">{t("Delete your account?")}</h3>
            <p className="note">{t("Your profile, messages and sign-in are erased and your collection and shards are lost. This cannot be undone.")}{p?.role === "CREATOR" && ` ${t("Your draws will be taken off sale.")}`}</p>
            {p?.hasPassword && (
              <label className="field"><span>{t("Confirm your password")}</span>
                <input type="password" autoComplete="current-password" value={delPassword} onChange={(e) => setDelPassword(e.target.value)} />
              </label>
            )}
            <div className="actions">
              <button className="btn btn-ghost" autoFocus disabled={delBusy} onClick={() => setDeleting(false)}>{t("Cancel")}</button>
              <button className="btn btn-primary danger" disabled={delBusy || (p?.hasPassword === true && !delPassword)} onClick={() => void deleteAccount()}>{t("Delete forever")}</button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
