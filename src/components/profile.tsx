"use client";

import Link from "next/link";
import { useCallback, useEffect, useState, type CSSProperties } from "react";
import { api, eur, LEVEL_COLORS, LEVEL_NAMES, type HistoryItem, type Profile } from "./types";

const dateFmt = new Intl.DateTimeFormat("fr-FR", { day: "2-digit", month: "short", hour: "2-digit", minute: "2-digit" });

export function ProfileView({ toast, onChanged, onLogout }: { toast: (m: string) => void; onChanged: () => Promise<void>; onLogout: () => void }) {
  const [p, setP] = useState<Profile | null>(null);
  const [history, setHistory] = useState<HistoryItem[]>([]);
  const [limit, setLimit] = useState("");

  const load = useCallback(async () => {
    try {
      const [me, h] = await Promise.all([api<Profile>("/api/me"), api<{ openings: HistoryItem[] }>("/api/me/history")]);
      setP(me); setHistory(h.openings);
      setLimit(me.weeklySpendLimitCents != null ? String(me.weeklySpendLimitCents / 100) : "");
    } catch (e) { toast((e as Error).message); }
  }, [toast]);
  useEffect(() => { queueMicrotask(() => void load()); }, [load]);

  async function saveLimit(euros: number) {
    try {
      await api("/api/me/limit", { method: "PUT", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ weeklySpendLimitCents: Math.round(euros * 100) }) });
      toast(`Limite fixée à ${eur(Math.round(euros * 100))} par semaine ✓`);
      await load(); await onChanged();
    } catch (e) { toast((e as Error).message); }
  }

  if (!p) return <p className="section note">Chargement…</p>;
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
          <p className="note">{p.email} · membre depuis le {new Date(p.memberSince).toLocaleDateString("fr-FR", { day: "numeric", month: "long", year: "numeric" })}</p>
          <span className={`status ${p.emailVerifiedAt ? "ok" : "ko"}`}>{p.emailVerifiedAt ? "✓ E-mail vérifié" : "E-mail non vérifié"}</span>{" "}
          <span className={`status ${p.ageVerifiedAt ? "ok" : "ko"}`}>{p.ageVerifiedAt ? "✓ Majorité vérifiée" : "Majorité non vérifiée"}</span>
          <p className="note">Connexion : {[p.hasPassword && "e-mail + mot de passe", p.googleLinked && "Google"].filter(Boolean).join(" · ")}</p>
        </div>
      </section>

      <section className="section wide">
        <div className="kpis">
          <div className="kpi"><b>{s.openings}</b><span>ouvertures</span></div>
          <div className="kpi"><b>{s.distinctPhotos}</b><span>photos différentes</span></div>
          <div className="kpi"><b className="shards">✦ {s.shards}</b><span>éclats</span></div>
          <div className="kpi"><b>{eur(s.totalSpentCents)}</b><span>dépensés au total</span></div>
          <div className="kpi"><b>{s.completedSeries}</b><span>série{s.completedSeries > 1 ? "s" : ""} complétée{s.completedSeries > 1 ? "s" : ""}</span></div>
          <div className="kpi"><b style={s.bestRarity ? ({ color: s.bestRarity.color } as CSSProperties) : undefined}>{s.bestRarity ? s.bestRarity.label : "–"}</b><span>meilleur tirage</span></div>
        </div>
      </section>

      <section className="section">
        <h2>Tes tirages par rang de rareté</h2>
        <p className="sub">Chaque collection a ses propres raretés : elles sont classées ici de la plus commune à la plus rare.</p>
        <div className="rates">
          {LEVEL_NAMES.map((name, lvl) => (
            <div key={name} className="rate-row simple" style={{ "--c": LEVEL_COLORS[lvl] } as CSSProperties}>
              <span className="rname"><i className="dot" />{name}</span>
              <div className="rbar"><i style={{ width: `${(s.countsByLevel[lvl] / maxCount) * 100}%` }} /></div>
              <b>{s.countsByLevel[lvl]}</b>
            </div>
          ))}
        </div>
      </section>

      <section className="section" id="limite">
        <h2>Ma limite de dépense</h2>
        <p className="sub">Sur 7 jours glissants. Tu peux la baisser à tout moment, avec effet immédiat. La relever n’est pas encore possible.</p>
        <div className="kv"><span>Dépensé sur 7 jours</span><b>{eur(p.weeklySpentCents)}{lim != null && ` / ${eur(lim)}`}</b></div>
        {lim == null && <p className="note">Aucune limite fixée pour l’instant : tu peux en définir une ci-dessous.</p>}
        {lim != null && <div className="bar"><i style={{ width: `${Math.min(100, (p.weeklySpentCents / Math.max(1, lim)) * 100)}%` }} /></div>}
        <div className="row">
          <input type="number" inputMode="decimal" min={0} max={p.maxWeeklyLimitCents / 100} step={1} value={limit} onChange={(e) => setLimit(e.target.value)} placeholder="Montant en €" aria-label="Limite hebdomadaire en euros" />
          <button className="btn btn-outline btn-sm" disabled={limit === ""} onClick={() => saveLimit(Number(limit))}>Fixer</button>
        </div>
        <div className="filters">
          {presets.map((v) => <button key={v} className="fchip" onClick={() => saveLimit(v)}>{v} €</button>)}
          <button className="fchip" onClick={() => saveLimit(0)}>Pause (0 €)</button>
        </div>
        <p className="note">Besoin d’aide ? <Link href="/legal/jeu-responsable">Jeu responsable</Link> · Joueurs Info Service 09 74 75 13 13.</p>
      </section>

      <section className="section">
        <h2>Historique</h2>
        <p className="sub">Tes 50 dernières ouvertures.</p>
        {history.length === 0 && <p className="note">Aucune ouverture pour l’instant.</p>}
        <ul className="history">
          {history.map((h) => (
            <li key={h.id} style={{ "--c": h.rarity.color } as CSSProperties}>
              <i className="dot" />
              <span className="t"><b>#{h.photo.number}</b> {h.photo.title} <small>· {h.rarity.label}{h.bundle === 10 ? " · ×10" : ""}</small></span>
              <span className={`pill ${h.isNew ? "new" : "dup"}`}>{h.isNew ? "NEW" : `+${h.shardsGained} ✦`}</span>
              <time>{dateFmt.format(new Date(h.at))}</time>
            </li>
          ))}
        </ul>
      </section>

      <section className="section">
        <h2>Mes données et mon compte</h2>
        <div className="row">
          <a className="btn btn-outline btn-sm" href="/api/me/export" download>Télécharger mes données</a>
          <button className="btn btn-outline btn-sm" onClick={onLogout}>Se déconnecter</button>
          <a className="btn btn-outline btn-sm danger" href="mailto:?subject=Suppression%20de%20mon%20compte%20OnlyCase">Demander la suppression</a>
        </div>
        <p className="note">
          Export au format JSON (achats, tirages, collection). La suppression se demande par e-mail ; certaines données de facturation
          doivent être conservées. Voir la <Link href="/legal/confidentialite">politique de confidentialité</Link>.
        </p>
      </section>
    </div>
  );
}
