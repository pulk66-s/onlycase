"use client";

/* eslint-disable @next/next/no-img-element */

import Link from "next/link";
import { useCallback, useEffect, useRef, useState, type CSSProperties } from "react";
import { MAX_PHOTOS_PER_SERIES, MIN_PHOTOS_TO_PUBLISH, MIN_RATE, priceError } from "@/lib/creator-rules";
import { MAX_TIERS, MIN_TIERS, TIER_PALETTE } from "@/lib/rarity";
import { api, eur, tierOf, type PityCfgInput, type Studio, type StudioCase, type StudioPhoto, type StudioSeries, type TierDef } from "./types";

const json = (method: string, body?: unknown): RequestInit => ({ method, headers: { "Content-Type": "application/json" }, body: body === undefined ? undefined : JSON.stringify(body) });
const toCents = (v: string) => Math.round(parseFloat(v.replace(",", ".")) * 100);
const fromCents = (c: number) => (c / 100).toFixed(2).replace(".", ",");

export function StudioView({ toast, onOpenCreator }: { toast: (m: string) => void; onOpenCreator: (handle: string) => void }) {
  const [studio, setStudio] = useState<Studio | null>(null);
  const [selected, setSelected] = useState<string | null>(null);

  const load = useCallback(async () => {
    try { setStudio(await api<Studio>("/api/creator")); } catch (e) { toast((e as Error).message); }
  }, [toast]);
  useEffect(() => { queueMicrotask(() => void load()); }, [load]);

  const run = useCallback(async (fn: () => Promise<unknown>, ok?: string) => {
    try { await fn(); if (ok) toast(ok); await load(); return true; } catch (e) { toast((e as Error).message); return false; }
  }, [load, toast]);

  if (!studio) return <p className="section note">Chargement…</p>;
  const c = studio.creator;
  if (!c || !c.active) return <BecomeCreator existing={c} run={run} />;

  const series = studio.series.find((s) => s.id === selected) ?? null;
  const total = studio.series.flatMap((s) => s.cases).reduce((a, x) => a + x.creatorShareCents, 0);
  const sales = studio.series.flatMap((s) => s.cases).reduce((a, x) => a + x.purchases, 0);

  return (
    <div className={`studio-grid${series ? " has-sel" : ""}`}>
      <aside className="studio-nav">
        <section className="section profile-head">
          <div className="avatar">{c.displayName.slice(0, 2).toUpperCase()}</div>
          <div>
            <h1>{c.displayName}</h1>
            <p className="note">@{c.handle}</p>
            <span className={`status ${c.kycVerified ? "ok" : "ko"}`}>{c.kycVerified ? "✓ Identité vérifiée" : "Identité non vérifiée"}</span>
          </div>
        </section>

        <section className="section">
          <div className="kpis">
            <div className="kpi"><b>{studio.series.length}</b><span>collection{studio.series.length > 1 ? "s" : ""}</span></div>
            <div className="kpi"><b>{sales}</b><span>achat{sales > 1 ? "s" : ""}</span></div>
            <div className="kpi"><b>{eur(total)}</b><span>ta part ({c.revenueShareBps / 100} %)</span></div>
          </div>
          <p className="note">Les versements ne sont pas encore branchés : ce montant est indicatif.</p>
          <div className="row" style={{ marginTop: 12 }}>
            <button className="btn btn-outline btn-sm" onClick={() => onOpenCreator(c.handle)}>Ma page publique</button>
            <button className="btn btn-outline btn-sm danger" onClick={() => {
              if (window.confirm("Repasser en compte simple ? Tes tirages seront retirés de la vente. Les collections déjà obtenues par les acheteurs restent intactes.")) {
                void run(() => api("/api/creator/disable", json("POST")), "Compte repassé en simple");
                setSelected(null);
              }
            }}>Repasser en compte simple</button>
          </div>
        </section>

        <section className="section">
          <h2>Mes collections</h2>
          <NewSeries run={run} onCreated={setSelected} />
          <div className="serlist">
            {studio.series.length === 0 && <p className="note">Crée ta première collection : ajoute des photos, choisis leurs raretés, fixe le prix des tirages, publie.</p>}
            {studio.series.map((s) => (
              <button key={s.id} className={`sercard${s.id === selected ? " on" : ""}`} onClick={() => setSelected(s.id)}>
                <div className="cover">{s.coverUrl ? <img src={s.coverUrl} alt="" /> : <span>{s.title.slice(0, 1)}</span>}</div>
                <div>
                  <b>{s.title}</b>
                  <p className="note">{s.photos.filter((p) => !p.isBonus).length} photos · {s.cases.length} tirage{s.cases.length > 1 ? "s" : ""}</p>
                  <span className={`status ${s.status === "LIVE" ? "ok" : "draft"}`}>{s.status === "LIVE" ? "En ligne" : "Brouillon"}</span>
                </div>
              </button>
            ))}
          </div>
        </section>
      </aside>

      <div className="studio-main">
        {series ? (
          <SeriesEditor key={series.id} s={series} kyc={c.kycVerified} run={run} onBack={() => setSelected(null)} />
        ) : (
          <section className="section studio-empty desktop-only">
            <h2>Sélectionne une collection</h2>
            <p className="sub">Choisis une collection à gauche pour modifier ses photos, ses raretés, ses probabilités et ses tirages — ou crées-en une nouvelle.</p>
          </section>
        )}
      </div>
    </div>
  );
}

function BecomeCreator({ existing, run }: { existing: Studio["creator"]; run: (fn: () => Promise<unknown>, ok?: string) => Promise<boolean> }) {
  const [handle, setHandle] = useState("");
  const [name, setName] = useState(existing?.displayName ?? "");
  const [bio, setBio] = useState(existing?.bio ?? "");
  const [terms, setTerms] = useState(false);
  return (
    <section className="section">
      <div className="eyebrow">Espace créateur</div>
      <h1>{existing ? "Réactiver mon compte créateur" : "Deviens créateur"}</h1>
      <p className="sub">
        Publie tes propres collections de photos : tu choisis la rareté de chaque photo et le prix de chaque tirage, et les membres ouvrent
        des cases pour les collectionner. Tu peux repasser en compte simple à tout moment.
        {existing && <> Tes anciens tirages restent désactivés jusqu’à ce que tu les réactives.</>}
      </p>
      <form className="auth-form" onSubmit={(e) => { e.preventDefault(); void run(() => api("/api/creator/enable", json("POST", { handle: existing ? existing.handle : handle, displayName: name, bio: bio || null, acceptTerms: terms })), "Compte créateur activé ✓"); }}>
        {!existing && (
          <label>Identifiant public<input type="text" required pattern="[a-z0-9_]{3,24}" value={handle} onChange={(e) => setHandle(e.target.value.toLowerCase())} /><small>3 à 24 caractères : a-z, 0-9, _ — définitif</small></label>
        )}
        <label>Nom d’affichage<input type="text" required minLength={2} maxLength={40} value={name} onChange={(e) => setName(e.target.value)} /></label>
        <label>Présentation (facultatif)<textarea maxLength={300} rows={3} value={bio} onChange={(e) => setBio(e.target.value)} /></label>
        <label className="check"><input type="checkbox" checked={terms} onChange={(e) => setTerms(e.target.checked)} />
          <span>J’ai lu et j’accepte les <Link href="/legal/conditions-createurs" target="_blank">conditions créateurs</Link> : je suis majeur, je détiens les droits de mes contenus et toutes les personnes représentées sont majeures et consentantes.</span>
        </label>
        <button className="btn btn-primary" type="submit" disabled={!terms || !name || (!existing && handle.length < 3)}>{existing ? "Réactiver" : "Activer le mode créateur"}</button>
      </form>
    </section>
  );
}

function NewSeries({ run, onCreated }: { run: (fn: () => Promise<unknown>) => Promise<boolean>; onCreated: (id: string) => void }) {
  const [title, setTitle] = useState("");
  return (
    <form className="row" onSubmit={(e) => {
      e.preventDefault();
      void run(async () => { const r = await api<{ id: string }>("/api/creator/series", json("POST", { title })); setTitle(""); onCreated(r.id); });
    }}>
      <input type="text" required minLength={2} maxLength={60} placeholder="Titre de la nouvelle collection" value={title} onChange={(e) => setTitle(e.target.value)} />
      <button className="btn btn-primary btn-sm" type="submit">+ Créer</button>
    </form>
  );
}

type Run = (fn: () => Promise<unknown>, ok?: string) => Promise<boolean>;
const fmtPct = (n: number) => String(Math.round(n * 100) / 100).replace(".", ",");
const parsePct = (v: string) => parseFloat(v.replace(",", "."));

function SeriesEditor({ s, kyc, run, onBack }: { s: StudioSeries; kyc: boolean; run: Run; onBack: () => void }) {
  const draft = s.status === "DRAFT";
  const [title, setTitle] = useState(s.title);
  const [desc, setDesc] = useState(s.description ?? "");
  const [defaultRarity, setDefaultRarity] = useState(s.tiers[0]?.key ?? "");
  const [attest, setAttest] = useState(false);
  const [uploading, setUploading] = useState<string | null>(null);
  const fileRef = useRef<HTMLInputElement>(null);
  const coverRef = useRef<HTMLInputElement>(null);

  const drawable = s.photos.filter((p) => !p.isBonus);
  const counts: Record<string, number> = {};
  for (const p of drawable) counts[p.rarity] = (counts[p.rarity] ?? 0) + 1;
  const issues = s.cases.flatMap((c) => c.issues.map((m) => `${c.name} : ${m}`));
  const ready = { photos: drawable.length >= MIN_PHOTOS_TO_PUBLISH, cases: s.cases.length > 0, kyc, rates: issues.length === 0 };

  async function upload(files: FileList | null, kind: "photos" | "cover") {
    if (!files || files.length === 0) return;
    const list = kind === "cover" ? [files[0]] : [...files];
    let done = 0, fail = 0;
    for (const f of list) {
      setUploading(`${done + fail + 1}/${list.length}`);
      const fd = new FormData();
      fd.append("file", f);
      if (kind === "photos") { fd.append("title", f.name.replace(/\.[^.]+$/, "")); fd.append("rarity", defaultRarity || s.tiers[0].key); }
      try { await api(`/api/creator/series/${s.id}/${kind}`, { method: "POST", body: fd }); done++; } catch (e) { fail++; window.alert(`${f.name} : ${(e as Error).message}`); }
    }
    setUploading(null);
    await run(async () => {}, fail ? undefined : `${done} fichier${done > 1 ? "s" : ""} envoyé${done > 1 ? "s" : ""} ✓`);
  }

  return (
    <div className="editor-cols">
      <div className="col-a">
      <section className="section">
        <button className="auth-link mobile-only" onClick={onBack}>← Mes collections</button>
        <div className="row between">
          <h2>{s.title}</h2>
          <span className={`status ${draft ? "draft" : "ok"}`}>{draft ? "Brouillon" : "En ligne"}</span>
        </div>
        <div className="auth-form">
          <label>Titre<input type="text" value={title} maxLength={60} onChange={(e) => setTitle(e.target.value)} /></label>
          <label>Description<textarea rows={2} maxLength={500} value={desc} onChange={(e) => setDesc(e.target.value)} /></label>
          <button className="btn btn-outline btn-sm" onClick={() => run(() => api(`/api/creator/series/${s.id}`, json("PATCH", { title, description: desc || null })), "Enregistré")}>Enregistrer</button>
        </div>
        <div className="coverbox">
          <div className="cover big">{s.coverUrl ? <img src={s.coverUrl} alt="Couverture" /> : <span>Pas de couverture</span>}</div>
          <div>
            <p className="note">Couverture <b>publique</b> affichée dans l’exploration : choisis une image non explicite.</p>
            <input ref={coverRef} type="file" accept="image/jpeg,image/png,image/webp" hidden onChange={(e) => { void upload(e.target.files, "cover"); e.target.value = ""; }} />
            <button className="btn btn-outline btn-sm" onClick={() => coverRef.current?.click()}>{s.coverUrl ? "Changer la couverture" : "Ajouter une couverture"}</button>
          </div>
        </div>
      </section>

      <TiersEditor s={s} counts={counts} draft={draft} run={run} />

      <section className="section">
        <h2>Photos ({drawable.length}{s.photos.some((p) => p.isBonus) ? " + 1 bonus" : ""}/{MAX_PHOTOS_PER_SERIES})</h2>
        <p className="sub">{draft ? "Attribue une rareté à chaque photo. Une fois publiée, la collection ne peut plus changer." : "Collection publiée : photos et raretés sont figées (les titres restent modifiables)."}</p>
        {draft && (
          <div className="row">
            <label className="inline-label">Rareté par défaut
              <select value={defaultRarity} onChange={(e) => setDefaultRarity(e.target.value)}>
                {s.tiers.map((t) => <option key={t.key} value={t.key}>{t.label}</option>)}
              </select>
            </label>
            <input ref={fileRef} type="file" multiple accept="image/jpeg,image/png,image/webp" hidden onChange={(e) => { void upload(e.target.files, "photos"); e.target.value = ""; }} />
            <button className="btn btn-primary btn-sm" disabled={!!uploading} onClick={() => fileRef.current?.click()}>{uploading ? `Envoi ${uploading}…` : "+ Ajouter des photos"}</button>
          </div>
        )}
        <div className="photogrid">
          {s.photos.map((p) => <PhotoCard key={p.id} p={p} tiers={s.tiers} draft={draft} run={run} />)}
        </div>
        {s.photos.length === 0 && <p className="note">Aucune photo pour l’instant (JPEG, PNG ou WebP, 12 Mo max, réencodées sans métadonnées).</p>}
      </section>

      </div>
      <div className="col-b">
      <section className="section">
        <h2>Tirages en vente</h2>
        <p className="sub">Chaque tirage a son prix <b>et ses propres probabilités</b> : propose par exemple un tirage standard et un tirage premium plus généreux. Les membres achètent celui qu’ils veulent. Les prix se changent à tout moment ; les probabilités sont figées dès le premier achat.</p>
        {s.cases.map((c) => <CaseEditor key={c.id} tiers={s.tiers} counts={counts} suggested={s.suggested} c={c} run={run} />)}
        <CaseEditor key={`new-${s.tiers.map((t) => t.key).join()}`} tiers={s.tiers} counts={counts} suggested={s.suggested} seriesId={s.id} run={run} />
      </section>

      {draft ? (
        <section className="section">
          <h2>Publier</h2>
          <ul className="checklist">
            <li className={ready.photos ? "ok" : ""}>{ready.photos ? "✓" : "○"} Au moins {MIN_PHOTOS_TO_PUBLISH} photos à collectionner ({drawable.length}/{MIN_PHOTOS_TO_PUBLISH})</li>
            <li className={ready.cases ? "ok" : ""}>{ready.cases ? "✓" : "○"} Au moins un tirage avec son prix</li>
            <li className={ready.rates ? "ok" : ""}>{ready.rates ? "✓" : "○"} Taux cohérents avec les photos{issues.length > 0 && <> — {issues[0]}</>}</li>
            <li className={ready.kyc ? "ok" : ""}>{ready.kyc ? "✓" : "○"} Identité vérifiée</li>
          </ul>
          <label className="check"><input type="checkbox" checked={attest} onChange={(e) => setAttest(e.target.checked)} />
            <span>Je certifie détenir tous les droits sur ces photos, que toutes les personnes représentées sont majeures et ont donné leur consentement écrit à cette publication.</span>
          </label>
          <div className="row" style={{ marginTop: 12 }}>
            <button className="btn btn-gold" disabled={!attest || !ready.photos || !ready.cases || !ready.kyc || !ready.rates}
              onClick={() => run(() => api(`/api/creator/series/${s.id}/publish`, json("POST", { attestRights: true })), "Collection publiée 🎉")}>Publier la collection</button>
            <button className="btn btn-outline btn-sm danger" onClick={() => { if (window.confirm("Supprimer cette collection et ses photos ?")) void run(async () => { await api(`/api/creator/series/${s.id}`, json("DELETE")); onBack(); }, "Collection supprimée"); }}>Supprimer</button>
          </div>
        </section>
      ) : (
        <section className="section"><p className="note">Collection en ligne. Pour changer des photos ou des raretés, crée une nouvelle collection.</p></section>
      )}
      </div>
    </div>
  );
}

/** Raretés de la collection : nom, couleur, éclats par doublon, ordre (de la plus commune à la plus rare). */
function TiersEditor({ s, counts, draft, run }: { s: StudioSeries; counts: Record<string, number>; draft: boolean; run: Run }) {
  const [tiers, setTiers] = useState<TierDef[]>(s.tiers);
  const dirty = JSON.stringify(tiers) !== JSON.stringify(s.tiers);
  const upd = (i: number, patch: Partial<TierDef>) => setTiers((t) => t.map((x, j) => (j === i ? { ...x, ...patch } : x)));
  const move = (i: number, d: -1 | 1) => setTiers((t) => { const n = [...t]; [n[i], n[i + d]] = [n[i + d], n[i]]; return n; });
  const add = () => setTiers((t) => [...t, { key: "", label: `Rareté ${t.length + 1}`, color: TIER_PALETTE[t.length % TIER_PALETTE.length], shards: 100 }]);
  const remove = (i: number) => setTiers((t) => t.filter((_, j) => j !== i));

  async function save() {
    // Les photos des raretés supprimées passent à la rareté voisine.
    const kept = new Set(tiers.map((t) => t.key));
    const reassign: Record<string, string> = {};
    for (const o of s.tiers) {
      if (kept.has(o.key)) continue;
      if ((counts[o.key] ?? 0) + s.photos.filter((p) => p.isBonus && p.rarity === o.key).length > 0) {
        const idx = s.tiers.findIndex((x) => x.key === o.key);
        const target = [...s.tiers.slice(0, idx).reverse(), ...s.tiers.slice(idx + 1)].find((x) => kept.has(x.key));
        if (!target) { window.alert("Garde au moins une rareté existante pour y déplacer les photos."); return; }
        reassign[o.key] = target.key;
      }
    }
    if (Object.keys(reassign).length && !window.confirm("Les photos des raretés supprimées passeront dans la rareté voisine. Continuer ?")) return;
    const sizeOrOrderChanged = tiers.length !== s.tiers.length || tiers.some((t, i) => t.key !== s.tiers[i]?.key);
    if (sizeOrOrderChanged && s.cases.length > 0 && !window.confirm("Changer le nombre ou l’ordre des raretés remet les probabilités des tirages à leurs valeurs suggérées. Continuer ?")) return;
    await run(() => api(`/api/creator/series/${s.id}/rarities`, json("PUT", { tiers, reassign })), "Raretés enregistrées ✓");
  }

  return (
    <section className="section">
      <h2>Raretés</h2>
      <p className="sub">
        {draft
          ? `Crée tes propres raretés (${MIN_TIERS} à ${MAX_TIERS}) : nom, couleur, et éclats gagnés quand on tire un doublon (fabriquer une photo coûte 5× ce montant). Classe-les de la plus commune à la plus rare : la dernière déclenche les effets maximum à l’ouverture.`
          : "Raretés figées (collection publiée)."}
      </p>
      <div className="tierlist">
        {tiers.map((t, i) => (
          <div key={t.key || `new-${i}`} className="tierrow" style={{ "--c": t.color } as CSSProperties}>
            <input type="color" value={t.color} disabled={!draft} onChange={(e) => upd(i, { color: e.target.value })} aria-label="Couleur" />
            <input type="text" value={t.label} maxLength={24} disabled={!draft} onChange={(e) => upd(i, { label: e.target.value })} aria-label="Nom de la rareté" />
            <label className="inline-label tiny">Éclats<input type="number" min={1} max={10000} value={t.shards} disabled={!draft} onChange={(e) => upd(i, { shards: Math.max(1, Math.round(Number(e.target.value) || 1)) })} /></label>
            <span className="tiercount">{t.key ? (counts[t.key] ?? 0) : 0} 📷</span>
            {draft && (
              <span className="tierbtns">
                <button className="iconbtn" disabled={i === 0} onClick={() => move(i, -1)} aria-label="Monter">↑</button>
                <button className="iconbtn" disabled={i === tiers.length - 1} onClick={() => move(i, 1)} aria-label="Descendre">↓</button>
                <button className="iconbtn danger" disabled={tiers.length <= MIN_TIERS} onClick={() => remove(i)} aria-label="Supprimer">✕</button>
              </span>
            )}
          </div>
        ))}
      </div>
      {draft && (
        <div className="row" style={{ marginTop: 10 }}>
          <button className="btn btn-outline btn-sm" disabled={tiers.length >= MAX_TIERS} onClick={add}>+ Ajouter une rareté</button>
          <button className="btn btn-primary btn-sm" disabled={!dirty} onClick={save}>Enregistrer les raretés</button>
          {dirty && <button className="auth-link" onClick={() => setTiers(s.tiers)}>Annuler</button>}
        </div>
      )}
    </section>
  );
}

/** Édition d'un tirage : nom, prix, probabilités par rareté et pitié. Sans `c`, crée un nouveau tirage. */
function CaseEditor({ tiers, counts, suggested, c, seriesId, run }: {
  tiers: TierDef[]; counts: Record<string, number>; suggested: StudioSeries["suggested"]; c?: StudioCase; seriesId?: string; run: Run;
}) {
  const init = c ?? { name: "", priceCents: 299, bundlePriceCents: 2690, ratesPercent: suggested.ratesPercent, pity: suggested.pity, locked: false, issues: [] as string[] };
  const [name, setName] = useState(init.name);
  const [price, setPrice] = useState(fromCents(init.priceCents));
  const [bundle, setBundle] = useState(fromCents(init.bundlePriceCents));
  const [rates, setRates] = useState(init.ratesPercent.map(fmtPct));
  const [hardOn, setHardOn] = useState(init.pity.topHard !== null);
  const [hard, setHard] = useState(String(init.pity.topHard ?? 90));
  const [everyOn, setEveryOn] = useState(init.pity.guaranteeEvery !== null);
  const [every, setEvery] = useState(String(init.pity.guaranteeEvery ?? 10));
  const [from, setFrom] = useState(init.pity.guaranteeFrom);

  const locked = c?.locked ?? false;
  const nums = rates.map(parsePct);
  const sum = nums.reduce((a, b) => a + (Number.isFinite(b) ? b : 0), 0);
  const sumOk = Math.abs(sum - 100) <= 0.011 && nums.every((n) => Number.isFinite(n) && n >= 0);
  const priceErr = priceError(toCents(price), toCents(bundle));
  const midTiers = tiers.map((t, i) => ({ t, i })).filter(({ i }) => i >= 1 && i <= tiers.length - 2);
  const warnings = tiers.flatMap((t, i) => {
    const n = counts[t.key] ?? 0, r = nums[i] ?? 0;
    if (n > 0 && r / 100 < MIN_RATE) return [`« ${t.label} » a ${n} photo${n > 1 ? "s" : ""} mais un taux trop bas : elles ne sortiraient jamais.`];
    if (n === 0 && r > 0) return [`« ${t.label} » a un taux mais aucune photo.`];
    return [];
  });
  const pity: PityCfgInput = { topHard: hardOn ? Number(hard) : null, guaranteeEvery: everyOn && midTiers.length > 0 ? Number(every) : null, guaranteeFrom: Math.min(Math.max(1, from), Math.max(1, tiers.length - 2)) };
  const valid = !priceErr && name.trim().length >= 2 && (locked || sumOk);

  const save = () => run(async () => {
    const body = { name, priceCents: toCents(price), bundlePriceCents: toCents(bundle), ...(locked ? {} : { rates: nums, pity }) };
    if (c) await api(`/api/creator/cases/${c.id}`, json("PATCH", body));
    else { await api(`/api/creator/series/${seriesId}/cases`, json("POST", body)); setName(""); }
  }, c ? "Tirage mis à jour ✓" : "Tirage ajouté ✓");

  return (
    <div className={`caserow${c && !c.active ? " off" : ""}${c ? "" : " new"}`}>
      <div className="row">
        <input type="text" value={name} maxLength={60} placeholder={c ? "Nom du tirage" : "Nouveau tirage — nom (ex. Tirage premium)"} onChange={(e) => setName(e.target.value)} aria-label="Nom du tirage" />
        {c && <label className="check small"><input type="checkbox" checked={c.active} onChange={(e) => run(() => api(`/api/creator/cases/${c.id}`, json("PATCH", { active: e.target.checked })), e.target.checked ? "Tirage en vente" : "Tirage retiré de la vente")} />En vente</label>}
      </div>
      <div className="row">
        <label className="inline-label">Prix ×1 (€)<input type="text" inputMode="decimal" value={price} onChange={(e) => setPrice(e.target.value)} /></label>
        <label className="inline-label">Prix ×10 (€)<input type="text" inputMode="decimal" value={bundle} onChange={(e) => setBundle(e.target.value)} /></label>
      </div>
      {priceErr && <p className="auth-msg error">{priceErr}</p>}

      <div className="ratebox">
        <div className="row between">
          <b>Probabilités</b>
          <span className={`sum ${sumOk ? "ok" : "ko"}`}>Total {fmtPct(sum)} %</span>
        </div>
        {tiers.map((t, i) => (
          <div key={t.key} className="rateedit" style={{ "--c": t.color } as CSSProperties}>
            <span className="rname"><i className="dot" />{t.label} <small>{counts[t.key] ?? 0} photo{(counts[t.key] ?? 0) > 1 ? "s" : ""}</small></span>
            <div className="rbar"><i style={{ width: `${Math.min(100, Math.max(0, nums[i] || 0))}%` }} /></div>
            <span className="pctin"><input type="text" inputMode="decimal" value={rates[i] ?? ""} disabled={locked} onChange={(e) => setRates((r) => r.map((x, j) => (j === i ? e.target.value : x)))} aria-label={`Taux ${t.label}`} />%</span>
          </div>
        ))}
        {!locked && (
          <div className="row">
            <button className="btn btn-outline btn-sm" onClick={() => setRates(suggested.ratesPercent.map(fmtPct))}>Suggestion automatique</button>
            <button className="auth-link" onClick={() => { const rest = nums.slice(0, -1).reduce((a, b) => a + (Number.isFinite(b) ? b : 0), 0); setRates((r) => r.map((x, j) => (j === r.length - 1 ? fmtPct(Math.max(0, 100 - rest)) : x))); }}>Compléter la dernière à 100 %</button>
          </div>
        )}
        {locked && <p className="note">Ce tirage a déjà des achats : ses probabilités sont figées. Pour les changer, crée un nouveau tirage.</p>}
      </div>

      <div className="ratebox">
        <b>Garanties (pitié)</b>
        <label className="check small"><input type="checkbox" checked={hardOn} disabled={locked} onChange={(e) => setHardOn(e.target.checked)} />
          « {tiers[tiers.length - 1]?.label} » garantie à l’ouverture n° <input type="number" min={10} max={1000} value={hard} disabled={locked || !hardOn} onChange={(e) => setHard(e.target.value)} className="tinyinput" /></label>
        {midTiers.length > 0 ? (
          <label className="check small"><input type="checkbox" checked={everyOn} disabled={locked} onChange={(e) => setEveryOn(e.target.checked)} />
            Au moins
            <select value={Math.min(Math.max(1, from), tiers.length - 2)} disabled={locked || !everyOn} onChange={(e) => setFrom(Number(e.target.value))}>
              {midTiers.map(({ t, i }) => <option key={t.key} value={i}>{t.label}</option>)}
            </select>
            garanti toutes les <input type="number" min={2} max={1000} value={every} disabled={locked || !everyOn} onChange={(e) => setEvery(e.target.value)} className="tinyinput" /> ouvertures</label>
        ) : <p className="note">Pas de garantie intermédiaire possible avec {tiers.length} raretés.</p>}
      </div>

      {[...warnings, ...(c?.issues ?? [])].filter((m, i, a) => a.indexOf(m) === i).map((m) => <p key={m} className="auth-msg error">{m}</p>)}
      <div className="row">
        <button className="btn btn-primary btn-sm" disabled={!valid} onClick={save}>{c ? "Enregistrer" : "+ Ajouter ce tirage"}</button>
        {c && c.purchases === 0 && <button className="auth-link danger" onClick={() => run(() => api(`/api/creator/cases/${c.id}`, json("DELETE")))}>Supprimer</button>}
      </div>
      {c && <p className="note">{c.purchases} achat{c.purchases > 1 ? "s" : ""} · {c.openings} ouverture{c.openings > 1 ? "s" : ""} · {eur(c.grossCents)} encaissés · ta part {eur(c.creatorShareCents)}</p>}
    </div>
  );
}

function PhotoCard({ p, tiers, draft, run }: { p: StudioPhoto; tiers: TierDef[]; draft: boolean; run: Run }) {
  const [title, setTitle] = useState(p.title);
  const tier = tierOf(tiers, p.rarity);
  const patch = (body: object) => run(() => api(`/api/creator/photos/${p.id}`, json("PATCH", body)));
  return (
    <div className={`pcard${p.isBonus ? " bonus" : ""}`} style={{ "--c": tier.color } as CSSProperties}>
      <div className="pimg"><img src={p.imageUrl} alt={p.title} /><span className="rtag">{p.isBonus ? "Bonus" : tier.label}</span></div>
      <input type="text" value={title} maxLength={60} onChange={(e) => setTitle(e.target.value)} onBlur={() => title !== p.title && patch({ title })} aria-label="Titre" />
      {draft && (
        <>
          <select value={p.rarity} disabled={p.isBonus} onChange={(e) => patch({ rarity: e.target.value })} aria-label="Rareté">
            {tiers.map((t) => <option key={t.key} value={t.key}>{t.label}</option>)}
          </select>
          <div className="row between">
            <label className="check small"><input type="checkbox" checked={p.isBonus} onChange={(e) => patch({ isBonus: e.target.checked })} />Bonus</label>
            <button className="auth-link danger" onClick={() => run(() => api(`/api/creator/photos/${p.id}`, json("DELETE")))}>Supprimer</button>
          </div>
        </>
      )}
    </div>
  );
}
