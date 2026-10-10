"use client";

/* eslint-disable @next/next/no-img-element */

import Link from "next/link";
import { useCallback, useEffect, useRef, useState, type CSSProperties } from "react";
import { MAX_PHOTOS_PER_SERIES, MIN_PHOTOS_TO_PUBLISH, previewRates, priceError } from "@/lib/creator-rules";
import { api, color, eur, pct, RARITIES, RARITY_LABEL, type Rarity, type Studio, type StudioCase, type StudioPhoto, type StudioSeries } from "./types";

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
    <>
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
          <button className="btn btn-outline btn-sm" onClick={() => onOpenCreator(c.handle)}>Voir ma page publique</button>
          <button className="btn btn-outline btn-sm danger" onClick={() => {
            if (window.confirm("Repasser en compte simple ? Tes tirages seront retirés de la vente. Les collections déjà obtenues par les acheteurs restent intactes.")) {
              void run(() => api("/api/creator/disable", json("POST")), "Compte repassé en simple");
              setSelected(null);
            }
          }}>Repasser en compte simple</button>
        </div>
      </section>

      {!series ? (
        <>
          <section className="section">
            <h2>Mes collections</h2>
            <NewSeries run={run} onCreated={setSelected} />
          </section>
          <div className="mcases">
            {studio.series.length === 0 && <p className="section note">Crée ta première collection : ajoute des photos, choisis leur rareté, fixe le prix des tirages, publie.</p>}
            {studio.series.map((s) => (
              <button key={s.id} className="sercard" onClick={() => setSelected(s.id)}>
                <div className="cover">{s.coverUrl ? <img src={s.coverUrl} alt="" /> : <span>{s.title.slice(0, 1)}</span>}</div>
                <div>
                  <b>{s.title}</b>
                  <p className="note">{s.photos.filter((p) => !p.isBonus).length} photos · {s.cases.length} tirage{s.cases.length > 1 ? "s" : ""}</p>
                  <span className={`status ${s.status === "LIVE" ? "ok" : "draft"}`}>{s.status === "LIVE" ? "En ligne" : "Brouillon"}</span>
                </div>
              </button>
            ))}
          </div>
        </>
      ) : (
        <SeriesEditor key={series.id} s={series} kyc={c.kycVerified} run={run} onBack={() => setSelected(null)} />
      )}
    </>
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

function SeriesEditor({ s, kyc, run, onBack }: { s: StudioSeries; kyc: boolean; run: (fn: () => Promise<unknown>, ok?: string) => Promise<boolean>; onBack: () => void }) {
  const draft = s.status === "DRAFT";
  const [title, setTitle] = useState(s.title);
  const [desc, setDesc] = useState(s.description ?? "");
  const [defaultRarity, setDefaultRarity] = useState<Rarity>("COMMON");
  const [attest, setAttest] = useState(false);
  const [uploading, setUploading] = useState<string | null>(null);
  const fileRef = useRef<HTMLInputElement>(null);
  const coverRef = useRef<HTMLInputElement>(null);

  const drawable = s.photos.filter((p) => !p.isBonus);
  const counts = Object.fromEntries(RARITIES.map((r) => [r, drawable.filter((p) => p.rarity === r).length])) as Record<Rarity, number>;
  const preview = previewRates(counts);
  const ready = { photos: drawable.length >= MIN_PHOTOS_TO_PUBLISH, cases: s.cases.length > 0, kyc };

  async function upload(files: FileList | null, kind: "photos" | "cover") {
    if (!files || files.length === 0) return;
    const list = kind === "cover" ? [files[0]] : [...files];
    let done = 0, fail = 0;
    for (const f of list) {
      setUploading(`${done + fail + 1}/${list.length}`);
      const fd = new FormData();
      fd.append("file", f);
      if (kind === "photos") { fd.append("title", f.name.replace(/\.[^.]+$/, "")); fd.append("rarity", defaultRarity); }
      try { await api(`/api/creator/series/${s.id}/${kind}`, { method: "POST", body: fd }); done++; } catch (e) { fail++; window.alert(`${f.name} : ${(e as Error).message}`); }
    }
    setUploading(null);
    await run(async () => {}, fail ? undefined : `${done} fichier${done > 1 ? "s" : ""} envoyé${done > 1 ? "s" : ""} ✓`);
  }

  return (
    <>
      <section className="section">
        <button className="auth-link" onClick={onBack}>← Mes collections</button>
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

      <section className="section">
        <h2>Photos ({drawable.length}{s.photos.some((p) => p.isBonus) ? " + 1 bonus" : ""}/{MAX_PHOTOS_PER_SERIES})</h2>
        <p className="sub">{draft ? "Choisis la rareté de chaque photo : plus une rareté est rare, moins elle sort. Une fois publiée, la collection ne peut plus changer." : "Collection publiée : photos et raretés sont figées (les titres restent modifiables)."}</p>
        {draft && (
          <div className="row">
            <label className="inline-label">Rareté par défaut
              <select value={defaultRarity} onChange={(e) => setDefaultRarity(e.target.value as Rarity)}>
                {RARITIES.map((r) => <option key={r} value={r}>{RARITY_LABEL[r]}</option>)}
              </select>
            </label>
            <input ref={fileRef} type="file" multiple accept="image/jpeg,image/png,image/webp" hidden onChange={(e) => { void upload(e.target.files, "photos"); e.target.value = ""; }} />
            <button className="btn btn-primary btn-sm" disabled={!!uploading} onClick={() => fileRef.current?.click()}>{uploading ? `Envoi ${uploading}…` : "+ Ajouter des photos"}</button>
          </div>
        )}
        <div className="photogrid">
          {s.photos.map((p) => <PhotoCard key={p.id} p={p} draft={draft} run={run} />)}
        </div>
        {s.photos.length === 0 && <p className="note">Aucune photo pour l’instant (JPEG, PNG ou WebP, 12 Mo max, réencodées sans métadonnées).</p>}
      </section>

      <section className="section">
        <h2>Taux de tirage</h2>
        <p className="sub">Calculés automatiquement d’après les raretés que tu utilises (base 60 / 25 / 10 / 4 / 1 %, renormalisée).</p>
        <div className="rates">
          {RARITIES.map((r, i) => (
            <div key={r} className="rate-row simple wide" style={{ "--c": color(r) } as CSSProperties}>
              <span className="rname"><i className="dot" />{RARITY_LABEL[r]}</span>
              <div className="rbar"><i style={{ width: `${preview.rates[i] * 100}%` }} /></div>
              <b>{counts[r]} · {pct(preview.rates[i], 0)}</b>
            </div>
          ))}
        </div>
        <p className="note">
          {preview.legendaryPity ? "Légendaire garanti à la 90ᵉ ouverture. " : "Pas de pitié légendaire (aucune photo légendaire). "}
          {preview.rarePity ? "Rare ou mieux garanti toutes les 10 ouvertures." : "Pas de garantie Rare+ (aucune photo Rare ni Épique)."}
        </p>
      </section>

      <section className="section">
        <h2>Tirages en vente</h2>
        <p className="sub">Plusieurs tirages possibles pour la même collection (prix différents, par exemple). Les membres achètent celui qu’ils veulent. Les prix se changent à tout moment.</p>
        {s.cases.map((c) => <CaseRow key={c.id} c={c} run={run} />)}
        <NewCase seriesId={s.id} run={run} />
      </section>

      {draft ? (
        <section className="section">
          <h2>Publier</h2>
          <ul className="checklist">
            <li className={ready.photos ? "ok" : ""}>{ready.photos ? "✓" : "○"} Au moins {MIN_PHOTOS_TO_PUBLISH} photos à collectionner ({drawable.length}/{MIN_PHOTOS_TO_PUBLISH})</li>
            <li className={ready.cases ? "ok" : ""}>{ready.cases ? "✓" : "○"} Au moins un tirage avec son prix</li>
            <li className={ready.kyc ? "ok" : ""}>{ready.kyc ? "✓" : "○"} Identité vérifiée</li>
          </ul>
          <label className="check"><input type="checkbox" checked={attest} onChange={(e) => setAttest(e.target.checked)} />
            <span>Je certifie détenir tous les droits sur ces photos, que toutes les personnes représentées sont majeures et ont donné leur consentement écrit à cette publication.</span>
          </label>
          <div className="row" style={{ marginTop: 12 }}>
            <button className="btn btn-gold" disabled={!attest || !ready.photos || !ready.cases || !ready.kyc}
              onClick={() => run(() => api(`/api/creator/series/${s.id}/publish`, json("POST", { attestRights: true })), "Collection publiée 🎉")}>Publier la collection</button>
            <button className="btn btn-outline btn-sm danger" onClick={() => { if (window.confirm("Supprimer cette collection et ses photos ?")) void run(async () => { await api(`/api/creator/series/${s.id}`, json("DELETE")); onBack(); }, "Collection supprimée"); }}>Supprimer</button>
          </div>
        </section>
      ) : (
        <section className="section"><p className="note">Collection en ligne. Pour changer des photos ou des raretés, crée une nouvelle collection.</p></section>
      )}
    </>
  );
}

function PhotoCard({ p, draft, run }: { p: StudioPhoto; draft: boolean; run: (fn: () => Promise<unknown>, ok?: string) => Promise<boolean> }) {
  const [title, setTitle] = useState(p.title);
  const patch = (body: object) => run(() => api(`/api/creator/photos/${p.id}`, json("PATCH", body)));
  return (
    <div className={`pcard${p.isBonus ? " bonus" : ""}`} style={{ "--c": color(p.rarity) } as CSSProperties}>
      <div className="pimg"><img src={p.imageUrl} alt={p.title} /><span className="rtag">{p.isBonus ? "Bonus" : RARITY_LABEL[p.rarity]}</span></div>
      <input type="text" value={title} maxLength={60} onChange={(e) => setTitle(e.target.value)} onBlur={() => title !== p.title && patch({ title })} aria-label="Titre" />
      {draft && (
        <>
          <select value={p.rarity} disabled={p.isBonus} onChange={(e) => patch({ rarity: e.target.value })} aria-label="Rareté">
            {RARITIES.map((r) => <option key={r} value={r}>{RARITY_LABEL[r]}</option>)}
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

function CaseRow({ c, run }: { c: StudioCase; run: (fn: () => Promise<unknown>, ok?: string) => Promise<boolean> }) {
  const [name, setName] = useState(c.name);
  const [price, setPrice] = useState(fromCents(c.priceCents));
  const [bundle, setBundle] = useState(fromCents(c.bundlePriceCents));
  const err = priceError(toCents(price), toCents(bundle));
  return (
    <div className={`caserow${c.active ? "" : " off"}`}>
      <div className="row">
        <input type="text" value={name} maxLength={60} onChange={(e) => setName(e.target.value)} aria-label="Nom du tirage" />
        <label className="check small"><input type="checkbox" checked={c.active} onChange={(e) => run(() => api(`/api/creator/cases/${c.id}`, json("PATCH", { active: e.target.checked })), e.target.checked ? "Tirage en vente" : "Tirage retiré de la vente")} />En vente</label>
      </div>
      <div className="row">
        <label className="inline-label">Prix ×1 (€)<input type="text" inputMode="decimal" value={price} onChange={(e) => setPrice(e.target.value)} /></label>
        <label className="inline-label">Prix ×10 (€)<input type="text" inputMode="decimal" value={bundle} onChange={(e) => setBundle(e.target.value)} /></label>
        <button className="btn btn-outline btn-sm" disabled={!!err} onClick={() => run(() => api(`/api/creator/cases/${c.id}`, json("PATCH", { name, priceCents: toCents(price), bundlePriceCents: toCents(bundle) })), "Tirage mis à jour")}>Enregistrer</button>
        {c.purchases === 0 && <button className="auth-link danger" onClick={() => run(() => api(`/api/creator/cases/${c.id}`, json("DELETE")))}>Supprimer</button>}
      </div>
      {err && <p className="auth-msg error">{err}</p>}
      <p className="note">{c.purchases} achat{c.purchases > 1 ? "s" : ""} · {c.openings} ouverture{c.openings > 1 ? "s" : ""} · {eur(c.grossCents)} encaissés · ta part {eur(c.creatorShareCents)}</p>
    </div>
  );
}

function NewCase({ seriesId, run }: { seriesId: string; run: (fn: () => Promise<unknown>, ok?: string) => Promise<boolean> }) {
  const [name, setName] = useState("");
  const [price, setPrice] = useState("2,99");
  const [bundle, setBundle] = useState("26,90");
  const err = priceError(toCents(price), toCents(bundle));
  return (
    <form className="caserow new" onSubmit={(e) => { e.preventDefault(); void run(async () => { await api(`/api/creator/series/${seriesId}/cases`, json("POST", { name, priceCents: toCents(price), bundlePriceCents: toCents(bundle) })); setName(""); }, "Tirage ajouté ✓"); }}>
      <b>Nouveau tirage</b>
      <div className="row">
        <input type="text" required minLength={2} maxLength={60} placeholder="Nom (ex. Tirage standard)" value={name} onChange={(e) => setName(e.target.value)} />
      </div>
      <div className="row">
        <label className="inline-label">Prix ×1 (€)<input type="text" inputMode="decimal" value={price} onChange={(e) => setPrice(e.target.value)} /></label>
        <label className="inline-label">Prix ×10 (€)<input type="text" inputMode="decimal" value={bundle} onChange={(e) => setBundle(e.target.value)} /></label>
        <button className="btn btn-primary btn-sm" type="submit" disabled={!!err || !name}>+ Ajouter</button>
      </div>
      {err && <p className="auth-msg error">{err}</p>}
    </form>
  );
}
