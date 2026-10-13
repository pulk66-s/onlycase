"use client";

/* eslint-disable @next/next/no-img-element */

import { Media } from "./media";
import Link from "next/link";
import { useCallback, useEffect, useRef, useState, type CSSProperties } from "react";
import { MAX_PHOTOS_PER_SERIES, MIN_PHOTOS_TO_PUBLISH, MIN_RATE, priceError } from "@/lib/creator-rules";
import { DEFAULT_TIERS, MAX_TIERS, MIN_TIERS, TIER_PALETTE } from "@/lib/rarity";
import { api, eur, tierOf, type PityCfgInput, type Studio, type StudioCase, type StudioPhoto, type StudioSeries, type TierDef } from "./types";

const json = (method: string, body?: unknown): RequestInit => ({ method, headers: { "Content-Type": "application/json" }, body: body === undefined ? undefined : JSON.stringify(body) });
const toCents = (v: string) => Math.round(parseFloat(v.replace(",", ".")) * 100);
const fromCents = (c: number) => (c / 100).toFixed(2);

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

  if (!studio) return <p className="section note">Loading…</p>;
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
            <span className={`status ${c.kycVerified ? "ok" : "ko"}`}>{c.kycVerified ? "✓ Identity verified" : "Identity not verified"}</span>
          </div>
        </section>

        <section className="section">
          <div className="kpis">
            <div className="kpi"><b>{studio.series.length}</b><span>{studio.series.length === 1 ? "collection" : "collections"}</span></div>
            <div className="kpi"><b>{sales}</b><span>{sales === 1 ? "purchase" : "purchases"}</span></div>
            <div className="kpi"><b>{eur(total)}</b><span>your share ({c.revenueShareBps / 100}%)</span></div>
          </div>
          <p className="note">Payouts are not connected yet: this amount is indicative.</p>
          <div className="row" style={{ marginTop: 12 }}>
            <button className="btn btn-outline btn-sm" onClick={() => onOpenCreator(c.handle)}>My public page</button>
            <button className="btn btn-outline btn-sm danger" onClick={() => {
              if (window.confirm("Switch back to a regular account? Your drops will be taken off sale. Collections already obtained by buyers remain intact.")) {
                void run(() => api("/api/creator/disable", json("POST")), "Switched back to a regular account");
                setSelected(null);
              }
            }}>Switch to a regular account</button>
          </div>
        </section>

        <section className="section">
          <h2>My collections</h2>
          <NewSeries run={run} onCreated={setSelected} />
          <div className="serlist">
            {studio.series.length === 0 && <p className="note">Create your first collection: add photos, pick their rarities, set the drop prices, publish.</p>}
            {studio.series.map((s) => (
              <button key={s.id} className={`sercard${s.id === selected ? " on" : ""}`} onClick={() => setSelected(s.id)}>
                <div className="cover">{s.coverUrl ? <img src={s.coverUrl} alt="" /> : <span>{s.title.slice(0, 1)}</span>}</div>
                <div>
                  <b>{s.title}</b>
                  <p className="note">{s.photos.filter((p) => !p.isBonus).length} {s.photos.filter((p) => !p.isBonus).length === 1 ? "photo" : "photos"} · {s.cases.length} {s.cases.length === 1 ? "drop" : "drops"}</p>
                  <span className={`status ${s.status === "LIVE" ? "ok" : s.status === "SUSPENDED" ? "ko" : "draft"}`}>{s.status === "LIVE" ? "Live" : s.status === "SUSPENDED" ? "Suspended" : s.status === "IN_REVIEW" ? "In review" : "Draft"}</span>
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
            <h2>Select a collection</h2>
            <p className="sub">Pick a collection on the left to edit its photos, rarities, odds and drops — or create a new one.</p>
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
      <div className="eyebrow">Creator studio</div>
      <h1>{existing ? "Reactivate my creator account" : "Become a creator"}</h1>
      <p className="sub">
        Publish your own photo collections: you choose the rarity of each photo and the price of each drop, and members open
        cases to collect them. You can switch back to a regular account at any time.
        {existing && <> Your old drops stay disabled until you reactivate them.</>}
      </p>
      <form className="auth-form" onSubmit={(e) => { e.preventDefault(); void run(() => api("/api/creator/enable", json("POST", { handle: existing ? existing.handle : handle, displayName: name, bio: bio || null, acceptTerms: terms })), "Creator account activated ✓"); }}>
        {!existing && (
          <label>Public handle<input type="text" required pattern="[a-z0-9_]{3,24}" value={handle} onChange={(e) => setHandle(e.target.value.toLowerCase())} /><small>3 to 24 characters: a-z, 0-9, _ — permanent</small></label>
        )}
        <label>Display name<input type="text" required minLength={2} maxLength={40} value={name} onChange={(e) => setName(e.target.value)} /></label>
        <label>Bio (optional)<textarea maxLength={300} rows={3} value={bio} onChange={(e) => setBio(e.target.value)} /></label>
        <label className="check"><input type="checkbox" checked={terms} onChange={(e) => setTerms(e.target.checked)} />
          <span>I have read and accept the <Link href="/legal/conditions-createurs" target="_blank">creator terms</Link>: I am an adult, I hold the rights to my content, and all people depicted are adults and consenting.</span>
        </label>
        <button className="btn btn-primary" type="submit" disabled={!terms || !name || (!existing && handle.length < 3)}>{existing ? "Reactivate" : "Enable creator mode"}</button>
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
      <input type="text" required minLength={2} maxLength={60} placeholder="New collection title" value={title} onChange={(e) => setTitle(e.target.value)} />
      <button className="btn btn-primary btn-sm" type="submit">+ Create</button>
    </form>
  );
}

type Run = (fn: () => Promise<unknown>, ok?: string) => Promise<boolean>;
const fmtPct = (n: number) => String(Math.round(n * 100) / 100);
const parsePct = (v: string) => parseFloat(v.replace(",", "."));

/** True when the collection uses anything beyond the basics: the simple view would hide it, so we start in the full view. Per-photo rarities are not "custom": the simple view handles them with the default rarities. */
function isCustomized(s: StudioSeries) {
  return (
    s.photos.some((p) => p.isBonus) || s.cases.length > 1 || !!s.description || !!s.coverUrl ||
    JSON.stringify(s.tiers) !== JSON.stringify(DEFAULT_TIERS)
  );
}

function SeriesEditor({ s, kyc, run, onBack }: { s: StudioSeries; kyc: boolean; run: Run; onBack: () => void }) {
  const draft = s.status === "DRAFT";
  const [advanced, setAdvanced] = useState(() => !draft || isCustomized(s));
  if (!advanced) return <SimpleEditor s={s} kyc={kyc} run={run} onBack={onBack} onMore={() => setAdvanced(true)} />;
  return <FullEditor s={s} kyc={kyc} run={run} onBack={onBack} onSimple={draft && !isCustomized(s) ? () => setAdvanced(false) : undefined} />;
}

/** Minimal creation: a title, photos (each with one of the default rarities) and a price. The drop and its odds are derived for you. */
function SimpleEditor({ s, kyc, run, onBack, onMore }: { s: StudioSeries; kyc: boolean; run: Run; onBack: () => void; onMore: () => void }) {
  const drop = s.cases[0];
  const [title, setTitle] = useState(s.title);
  const [price, setPrice] = useState(fromCents(drop?.priceCents ?? 299));
  const [attest, setAttest] = useState(false);
  const [uploading, setUploading] = useState<string | null>(null);
  const fileRef = useRef<HTMLInputElement>(null);

  const drawable = s.photos.length;
  const counts: Record<string, number> = {};
  for (const p of s.photos) counts[p.rarity] = (counts[p.rarity] ?? 0) + 1;
  const priceCents = toCents(price);
  const bundleCents = Math.round(priceCents * 10 * 0.9); // 10% off the bundle of 10
  const priceErr = priceError(priceCents, bundleCents);
  const missing = [
    drawable < MIN_PHOTOS_TO_PUBLISH && `add ${MIN_PHOTOS_TO_PUBLISH - drawable} more ${MIN_PHOTOS_TO_PUBLISH - drawable === 1 ? "photo" : "photos"} (at least ${MIN_PHOTOS_TO_PUBLISH})`,
    priceErr,
    !kyc && "verify your identity",
    !attest && "certify your rights below",
  ].filter(Boolean) as string[];

  async function upload(files: FileList | null) {
    if (!files || files.length === 0) return;
    const list = [...files];
    let done = 0, fail = 0;
    for (const f of list) {
      setUploading(`${done + fail + 1}/${list.length}`);
      const fd = new FormData();
      fd.append("file", f);
      fd.append("title", f.name.replace(/\.[^.]+$/, ""));
      fd.append("rarity", s.tiers[0].key);
      try { await api(`/api/creator/series/${s.id}/photos`, { method: "POST", body: fd }); done++; } catch (e) { fail++; window.alert(`${f.name}: ${(e as Error).message}`); }
    }
    setUploading(null);
    await run(async () => {}, fail ? undefined : `${done} ${done === 1 ? "file" : "files"} uploaded ✓`);
  }

  /** Creates the drop on first save; afterwards updates the price (and re-syncs the odds with the photos while nothing was sold). */
  async function savePrice() {
    const prices = { priceCents, bundlePriceCents: bundleCents };
    if (!drop) await api(`/api/creator/series/${s.id}/cases`, json("POST", { name: s.title, ...prices }));
    else if (drop.locked) await api(`/api/creator/cases/${drop.id}`, json("PATCH", prices));
    else await api(`/api/creator/cases/${drop.id}`, json("PATCH", { ...prices, rates: s.suggested.ratesPercent.map((n) => parsePct(fmtPct(n))), pity: s.suggested.pity }));
  }

  return (
    <div className="editor-cols one">
      <div className="col-a">
        <section className="section">
          <button className="auth-link mobile-only" onClick={onBack}>← My collections</button>
          <div className="row between">
            <h2>New collection</h2>
            <span className="status draft">Draft</span>
          </div>
          <div className="row">
            <input type="text" value={title} maxLength={60} minLength={2} aria-label="Title" placeholder="Collection title" onChange={(e) => setTitle(e.target.value)} />
            <button className="btn btn-outline btn-sm" disabled={title.trim().length < 2 || title === s.title} onClick={() => run(() => api(`/api/creator/series/${s.id}`, json("PATCH", { title })), "Saved")}>Save</button>
          </div>
        </section>

        <section className="section">
          <div className="row between">
            <h2>Photos ({drawable}/{MAX_PHOTOS_PER_SERIES})</h2>
            <input ref={fileRef} type="file" multiple accept="image/jpeg,image/png,image/webp" hidden onChange={(e) => { void upload(e.target.files); e.target.value = ""; }} />
            <button className="btn btn-primary btn-sm" disabled={!!uploading} onClick={() => fileRef.current?.click()}>{uploading ? `Uploading ${uploading}…` : "+ Add photos"}</button>
          </div>
          <p className="note">Set each photo&apos;s rarity: the rarer it is, the less often it is drawn. Photos of the same rarity have the same chance. JPEG, PNG or WebP, 12 MB max.</p>
          {drawable > 0 && (
            <ul className="simple-odds">
              {s.tiers.map((t, i) => (counts[t.key] ?? 0) > 0 && (
                <li key={t.key} style={{ "--c": t.color } as CSSProperties}>
                  <i className="dot" />{t.label} <small>{counts[t.key]} {counts[t.key] === 1 ? "photo" : "photos"} · {fmtPct(s.suggested.ratesPercent[i] ?? 0)}% of openings</small>
                </li>
              ))}
            </ul>
          )}
          <div className="photogrid">
            {s.photos.map((p) => <PhotoCard key={p.id} p={p} tiers={s.tiers} draft run={run} simple />)}
          </div>
        </section>

        <section className="section">
          <h2>Price</h2>
          <div className="row">
            <label className="inline-label">Price per opening (€)<input type="text" inputMode="decimal" value={price} onChange={(e) => setPrice(e.target.value)} /></label>
            <button className="btn btn-outline btn-sm" disabled={!!priceErr || (!!drop && toCents(price) === drop.priceCents)} onClick={() => run(savePrice, "Price saved ✓")}>Save price</button>
          </div>
          {priceErr ? <p className="auth-msg error">{priceErr}</p> : <p className="note">A bundle of 10 openings is offered at {eur(bundleCents)} (10% off).</p>}
        </section>

        <section className="section">
          <h2>Submit for review</h2>
          <label className="check"><input type="checkbox" checked={attest} onChange={(e) => setAttest(e.target.checked)} />
            <span>I certify that I hold all rights to these photos, and that all people depicted are adults and have given their written consent to this publication.</span>
          </label>
          {missing.length > 0 && <p className="note">To submit: {missing.join(", ")}.</p>}
          <div className="row" style={{ marginTop: 12 }}>
            <button className="btn btn-gold" disabled={missing.length > 0}
              onClick={() => run(async () => { await savePrice(); await api(`/api/creator/series/${s.id}/publish`, json("POST", { attestRights: true })); }, "Collection submitted for review ✓")}>Submit for review</button>
            <button className="btn btn-outline btn-sm danger" onClick={() => { if (window.confirm("Delete this collection and its photos?")) void run(async () => { await api(`/api/creator/series/${s.id}`, json("DELETE")); onBack(); }, "Collection deleted"); }}>Delete</button>
          </div>
        </section>

        <section className="section">
          <button className="btn btn-outline wide" onClick={onMore}>More customization</button>
          <p className="note">Cover and description, your own rarities, odds, guarantees and a bonus photo.</p>
        </section>
      </div>
    </div>
  );
}

function FullEditor({ s, kyc, run, onBack, onSimple }: { s: StudioSeries; kyc: boolean; run: Run; onBack: () => void; onSimple?: () => void }) {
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
  const issues = s.cases.flatMap((c) => c.issues.map((m) => `${c.name}: ${m}`));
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
      try { await api(`/api/creator/series/${s.id}/${kind}`, { method: "POST", body: fd }); done++; } catch (e) { fail++; window.alert(`${f.name}: ${(e as Error).message}`); }
    }
    setUploading(null);
    await run(async () => {}, fail ? undefined : `${done} ${done === 1 ? "file" : "files"} uploaded ✓`);
  }

  return (
    <div className="editor-cols">
      <div className="col-a">
      <section className="section">
        <button className="auth-link mobile-only" onClick={onBack}>← My collections</button>
        <div className="row between">
          <h2>{s.title}</h2>
          <span className={`status ${draft || s.status === "IN_REVIEW" ? "draft" : "ok"}`}>{draft ? "Draft" : s.status === "IN_REVIEW" ? "In review" : "Live"}</span>
        </div>
        {onSimple && <button className="auth-link" onClick={onSimple}>← Back to the simple view</button>}
        <div className="auth-form">
          <label>Title<input type="text" value={title} maxLength={60} onChange={(e) => setTitle(e.target.value)} /></label>
          <label>Description<textarea rows={2} maxLength={500} value={desc} onChange={(e) => setDesc(e.target.value)} /></label>
          <button className="btn btn-outline btn-sm" onClick={() => run(() => api(`/api/creator/series/${s.id}`, json("PATCH", { title, description: desc || null })), "Saved")}>Save</button>
        </div>
        <div className="coverbox">
          <div className="cover big">{s.coverUrl ? <img src={s.coverUrl} alt="Cover" /> : <span>No cover</span>}</div>
          <div>
            <p className="note"><b>Public</b> cover shown in Explore: pick a non-explicit image.</p>
            <input ref={coverRef} type="file" accept="image/jpeg,image/png,image/webp" hidden onChange={(e) => { void upload(e.target.files, "cover"); e.target.value = ""; }} />
            <button className="btn btn-outline btn-sm" onClick={() => coverRef.current?.click()}>{s.coverUrl ? "Change cover" : "Add a cover"}</button>
          </div>
        </div>
      </section>

      <TiersEditor s={s} counts={counts} draft={draft} run={run} />

      <section className="section">
        <h2>Photos ({drawable.length}{s.photos.some((p) => p.isBonus) ? " + 1 bonus" : ""}/{MAX_PHOTOS_PER_SERIES})</h2>
        {draft && s.reviewNote && <p className="auth-msg error" role="alert">Sent back by a moderator: {s.reviewNote}</p>}
        <p className="sub">{draft ? "Assign a rarity to each photo. Once submitted, the collection can no longer change." : "Submitted or published collection: photos and rarities are locked (titles can still be edited)."}</p>
        {draft && (
          <div className="row">
            <label className="inline-label">Default rarity
              <select value={defaultRarity} onChange={(e) => setDefaultRarity(e.target.value)}>
                {s.tiers.map((t) => <option key={t.key} value={t.key}>{t.label}</option>)}
              </select>
            </label>
            <input ref={fileRef} type="file" multiple accept="image/jpeg,image/png,image/webp,image/gif,video/mp4,video/webm" hidden onChange={(e) => { void upload(e.target.files, "photos"); e.target.value = ""; }} />
            <button className="btn btn-primary btn-sm" disabled={!!uploading} onClick={() => fileRef.current?.click()}>{uploading ? `Uploading ${uploading}…` : "+ Add photos"}</button>
          </div>
        )}
        <div className="photogrid">
          {s.photos.map((p) => <PhotoCard key={p.id} p={p} tiers={s.tiers} draft={draft} run={run} />)}
        </div>
        {s.photos.length === 0 && <p className="note">No photos yet (JPEG, PNG or WebP, 12 MB max, re-encoded without metadata).</p>}
      </section>

      </div>
      <div className="col-b">
      <section className="section">
        <h2>Drops on sale</h2>
        <p className="sub">Each drop has its own price <b>and its own odds</b>: for example, offer a standard drop and a more generous premium one. Members buy whichever they like. Prices can be changed at any time; odds are locked after the first purchase.</p>
        {s.cases.map((c) => <CaseEditor key={c.id} tiers={s.tiers} counts={counts} suggested={s.suggested} c={c} run={run} />)}
        <CaseEditor key={`new-${s.tiers.map((t) => t.key).join()}`} tiers={s.tiers} counts={counts} suggested={s.suggested} seriesId={s.id} run={run} />
      </section>

      {draft ? (
        <section className="section">
          <h2>Submit for review</h2>
          <ul className="checklist">
            <li className={ready.photos ? "ok" : ""}>{ready.photos ? "✓" : "○"} At least {MIN_PHOTOS_TO_PUBLISH} photos to collect ({drawable.length}/{MIN_PHOTOS_TO_PUBLISH})</li>
            <li className={ready.cases ? "ok" : ""}>{ready.cases ? "✓" : "○"} At least one drop with its price</li>
            <li className={ready.rates ? "ok" : ""}>{ready.rates ? "✓" : "○"} Rates consistent with the photos{issues.length > 0 && <> — {issues[0]}</>}</li>
            <li className={ready.kyc ? "ok" : ""}>{ready.kyc ? "✓" : "○"} Identity verified</li>
          </ul>
          <label className="check"><input type="checkbox" checked={attest} onChange={(e) => setAttest(e.target.checked)} />
            <span>I certify that I hold all rights to these photos, and that all people depicted are adults and have given their written consent to this publication.</span>
          </label>
          <div className="row" style={{ marginTop: 12 }}>
            <button className="btn btn-gold" disabled={!attest || !ready.photos || !ready.cases || !ready.kyc || !ready.rates}
              onClick={() => run(() => api(`/api/creator/series/${s.id}/publish`, json("POST", { attestRights: true })), "Collection submitted for review ✓")}>Submit for review</button>
            <button className="btn btn-outline btn-sm danger" onClick={() => { if (window.confirm("Delete this collection and its photos?")) void run(async () => { await api(`/api/creator/series/${s.id}`, json("DELETE")); onBack(); }, "Collection deleted"); }}>Delete</button>
          </div>
        </section>
      ) : (
        <section className="section"><p className="note">{s.status === "IN_REVIEW" ? "Submitted: a moderator is reviewing this collection. It goes on sale once approved." : "Live collection. To change photos or rarities, create a new collection."}</p></section>
      )}
      </div>
    </div>
  );
}

/** Collection rarities: name, color, shards per duplicate, order (most common to rarest). */
function TiersEditor({ s, counts, draft, run }: { s: StudioSeries; counts: Record<string, number>; draft: boolean; run: Run }) {
  const [tiers, setTiers] = useState<TierDef[]>(s.tiers);
  const dirty = JSON.stringify(tiers) !== JSON.stringify(s.tiers);
  const upd = (i: number, patch: Partial<TierDef>) => setTiers((t) => t.map((x, j) => (j === i ? { ...x, ...patch } : x)));
  const move = (i: number, d: -1 | 1) => setTiers((t) => { const n = [...t]; [n[i], n[i + d]] = [n[i + d], n[i]]; return n; });
  const add = () => setTiers((t) => [...t, { key: "", label: `Rarity ${t.length + 1}`, color: TIER_PALETTE[t.length % TIER_PALETTE.length], shards: 100 }]);
  const remove = (i: number) => setTiers((t) => t.filter((_, j) => j !== i));

  async function save() {
    // Photos of deleted rarities move to the neighbouring rarity.
    const kept = new Set(tiers.map((t) => t.key));
    const reassign: Record<string, string> = {};
    for (const o of s.tiers) {
      if (kept.has(o.key)) continue;
      if ((counts[o.key] ?? 0) + s.photos.filter((p) => p.isBonus && p.rarity === o.key).length > 0) {
        const idx = s.tiers.findIndex((x) => x.key === o.key);
        const target = [...s.tiers.slice(0, idx).reverse(), ...s.tiers.slice(idx + 1)].find((x) => kept.has(x.key));
        if (!target) { window.alert("Keep at least one existing rarity to move the photos into."); return; }
        reassign[o.key] = target.key;
      }
    }
    if (Object.keys(reassign).length && !window.confirm("Photos of deleted rarities will move to the neighbouring rarity. Continue?")) return;
    const sizeOrOrderChanged = tiers.length !== s.tiers.length || tiers.some((t, i) => t.key !== s.tiers[i]?.key);
    if (sizeOrOrderChanged && s.cases.length > 0 && !window.confirm("Changing the number or order of rarities resets the drop odds to their suggested values. Continue?")) return;
    await run(() => api(`/api/creator/series/${s.id}/rarities`, json("PUT", { tiers, reassign })), "Rarities saved ✓");
  }

  return (
    <section className="section">
      <h2>Rarities</h2>
      <p className="sub">
        {draft
          ? `Create your own rarities (${MIN_TIERS} to ${MAX_TIERS}): name, color, and shards earned when a duplicate is drawn (shards are spent to craft free case openings; a case costs ten average duplicates). Rank them from most common to rarest: the last one triggers the maximum effects on opening.`
          : "Rarities locked (published collection)."}
      </p>
      <div className="tierlist">
        {tiers.map((t, i) => (
          <div key={t.key || `new-${i}`} className="tierrow" style={{ "--c": t.color } as CSSProperties}>
            <input type="color" value={t.color} disabled={!draft} onChange={(e) => upd(i, { color: e.target.value })} aria-label="Color" />
            <input type="text" value={t.label} maxLength={24} disabled={!draft} onChange={(e) => upd(i, { label: e.target.value })} aria-label="Rarity name" />
            <label className="inline-label tiny">Shards<input type="number" min={1} max={10000} value={t.shards} disabled={!draft} onChange={(e) => upd(i, { shards: Math.max(1, Math.round(Number(e.target.value) || 1)) })} /></label>
            <span className="tiercount">{t.key ? (counts[t.key] ?? 0) : 0} 📷</span>
            {draft && (
              <span className="tierbtns">
                <button className="iconbtn" disabled={i === 0} onClick={() => move(i, -1)} aria-label="Move up">↑</button>
                <button className="iconbtn" disabled={i === tiers.length - 1} onClick={() => move(i, 1)} aria-label="Move down">↓</button>
                <button className="iconbtn danger" disabled={tiers.length <= MIN_TIERS} onClick={() => remove(i)} aria-label="Delete">✕</button>
              </span>
            )}
          </div>
        ))}
      </div>
      {draft && (
        <div className="row" style={{ marginTop: 10 }}>
          <button className="btn btn-outline btn-sm" disabled={tiers.length >= MAX_TIERS} onClick={add}>+ Add a rarity</button>
          <button className="btn btn-primary btn-sm" disabled={!dirty} onClick={save}>Save rarities</button>
          {dirty && <button className="auth-link" onClick={() => setTiers(s.tiers)}>Cancel</button>}
        </div>
      )}
    </section>
  );
}

/** Drop editor: name, price, odds per rarity and pity. Without `c`, creates a new drop. */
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
    if (n > 0 && r / 100 < MIN_RATE) return [`"${t.label}" has ${n} ${n === 1 ? "photo" : "photos"} but a rate too low: ${n === 1 ? "it" : "they"} would never drop.`];
    if (n === 0 && r > 0) return [`"${t.label}" has a rate but no photos.`];
    return [];
  });
  const pity: PityCfgInput = { topHard: hardOn ? Number(hard) : null, guaranteeEvery: everyOn && midTiers.length > 0 ? Number(every) : null, guaranteeFrom: Math.min(Math.max(1, from), Math.max(1, tiers.length - 2)) };
  const valid = !priceErr && name.trim().length >= 2 && (locked || sumOk);

  const save = () => run(async () => {
    const body = { name, priceCents: toCents(price), bundlePriceCents: toCents(bundle), ...(locked ? {} : { rates: nums, pity }) };
    if (c) await api(`/api/creator/cases/${c.id}`, json("PATCH", body));
    else { await api(`/api/creator/series/${seriesId}/cases`, json("POST", body)); setName(""); }
  }, c ? "Drop updated ✓" : "Drop added ✓");

  return (
    <div className={`caserow${c && !c.active ? " off" : ""}${c ? "" : " new"}`}>
      <div className="row">
        <input type="text" value={name} maxLength={60} placeholder={c ? "Drop name" : "New drop — name (e.g. Premium drop)"} onChange={(e) => setName(e.target.value)} aria-label="Drop name" />
        {c && <label className="check small"><input type="checkbox" checked={c.active} onChange={(e) => run(() => api(`/api/creator/cases/${c.id}`, json("PATCH", { active: e.target.checked })), e.target.checked ? "Drop on sale" : "Drop taken off sale")} />On sale</label>}
      </div>
      <div className="row">
        <label className="inline-label">Price ×1 (€)<input type="text" inputMode="decimal" value={price} onChange={(e) => setPrice(e.target.value)} /></label>
        <label className="inline-label">Price ×10 (€)<input type="text" inputMode="decimal" value={bundle} onChange={(e) => setBundle(e.target.value)} /></label>
      </div>
      {priceErr && <p className="auth-msg error">{priceErr}</p>}

      <div className="ratebox">
        <div className="row between">
          <b>Odds</b>
          <span className={`sum ${sumOk ? "ok" : "ko"}`}>Total {fmtPct(sum)}%</span>
        </div>
        {tiers.map((t, i) => (
          <div key={t.key} className="rateedit" style={{ "--c": t.color } as CSSProperties}>
            <span className="rname"><i className="dot" />{t.label} <small>{counts[t.key] ?? 0} {(counts[t.key] ?? 0) === 1 ? "photo" : "photos"}</small></span>
            <div className="rbar"><i style={{ width: `${Math.min(100, Math.max(0, nums[i] || 0))}%` }} /></div>
            <span className="pctin"><input type="text" inputMode="decimal" value={rates[i] ?? ""} disabled={locked} onChange={(e) => setRates((r) => r.map((x, j) => (j === i ? e.target.value : x)))} aria-label={`Rate ${t.label}`} />%</span>
          </div>
        ))}
        {!locked && (
          <div className="row">
            <button className="btn btn-outline btn-sm" onClick={() => setRates(suggested.ratesPercent.map(fmtPct))}>Auto-suggest</button>
            <button className="auth-link" onClick={() => { const rest = nums.slice(0, -1).reduce((a, b) => a + (Number.isFinite(b) ? b : 0), 0); setRates((r) => r.map((x, j) => (j === r.length - 1 ? fmtPct(Math.max(0, 100 - rest)) : x))); }}>Fill the last one to 100%</button>
          </div>
        )}
        {locked && <p className="note">This drop already has purchases: its odds are locked. To change them, create a new drop.</p>}
      </div>

      <div className="ratebox">
        <b>Guarantees (pity)</b>
        <label className="check small"><input type="checkbox" checked={hardOn} disabled={locked} onChange={(e) => setHardOn(e.target.checked)} />
          “{tiers[tiers.length - 1]?.label}” guaranteed at opening # <input type="number" min={10} max={1000} value={hard} disabled={locked || !hardOn} onChange={(e) => setHard(e.target.value)} className="tinyinput" /></label>
        {midTiers.length > 0 ? (
          <label className="check small"><input type="checkbox" checked={everyOn} disabled={locked} onChange={(e) => setEveryOn(e.target.checked)} />
            At least
            <select value={Math.min(Math.max(1, from), tiers.length - 2)} disabled={locked || !everyOn} onChange={(e) => setFrom(Number(e.target.value))}>
              {midTiers.map(({ t, i }) => <option key={t.key} value={i}>{t.label}</option>)}
            </select>
            guaranteed every <input type="number" min={2} max={1000} value={every} disabled={locked || !everyOn} onChange={(e) => setEvery(e.target.value)} className="tinyinput" /> openings</label>
        ) : <p className="note">No intermediate guarantee possible with {tiers.length} rarities.</p>}
      </div>

      {[...warnings, ...(c?.issues ?? [])].filter((m, i, a) => a.indexOf(m) === i).map((m) => <p key={m} className="auth-msg error">{m}</p>)}
      <div className="row">
        <button className="btn btn-primary btn-sm" disabled={!valid} onClick={save}>{c ? "Save" : "+ Add this drop"}</button>
        {c && c.purchases === 0 && <button className="auth-link danger" onClick={() => run(() => api(`/api/creator/cases/${c.id}`, json("DELETE")))}>Delete</button>}
      </div>
      {c && <p className="note">{c.purchases} {c.purchases === 1 ? "purchase" : "purchases"} · {c.openings} {c.openings === 1 ? "opening" : "openings"} · {eur(c.grossCents)} collected · your share {eur(c.creatorShareCents)}</p>}
    </div>
  );
}

function PhotoCard({ p, tiers, draft, run, simple }: { p: StudioPhoto; tiers: TierDef[]; draft: boolean; run: Run; simple?: boolean }) {
  const [title, setTitle] = useState(p.title);
  const tier = tierOf(tiers, p.rarity);
  const patch = (body: object) => run(() => api(`/api/creator/photos/${p.id}`, json("PATCH", body)));
  return (
    <div className={`pcard${p.isBonus ? " bonus" : ""}`} style={{ "--c": tier.color } as CSSProperties}>
      <div className="pimg"><Media src={p.imageUrl} kind={p.kind} alt={p.title} thumb />{p.hidden && <span className="removed-tag" title="Taken down by a moderator">Removed</span>}{!simple && <span className="rtag">{p.isBonus ? "Bonus" : tier.label}</span>}</div>
      <input type="text" value={title} maxLength={60} onChange={(e) => setTitle(e.target.value)} onBlur={() => title !== p.title && patch({ title })} aria-label="Title" />
      {!simple && (
        <label className="check small" title="Shown blurred on the case page to tempt buyers (the sharp photo is never sent)">
          <input type="checkbox" checked={p.isPreview} disabled={p.hidden} onChange={(e) => patch({ isPreview: e.target.checked })} />Teaser (blurred)
        </label>
      )}
      {draft && simple && (
        <>
          <select value={p.rarity} onChange={(e) => patch({ rarity: e.target.value })} aria-label="Rarity">
            {tiers.map((t) => <option key={t.key} value={t.key}>{t.label}</option>)}
          </select>
          <div className="row between"><span /><button className="auth-link danger" onClick={() => run(() => api(`/api/creator/photos/${p.id}`, json("DELETE")))}>Delete</button></div>
        </>
      )}
      {draft && !simple && (
        <>
          <select value={p.rarity} disabled={p.isBonus} onChange={(e) => patch({ rarity: e.target.value })} aria-label="Rarity">
            {tiers.map((t) => <option key={t.key} value={t.key}>{t.label}</option>)}
          </select>
          <div className="row between">
            <label className="check small"><input type="checkbox" checked={p.isBonus} onChange={(e) => patch({ isBonus: e.target.checked })} />Bonus</label>
            <button className="auth-link danger" onClick={() => run(() => api(`/api/creator/photos/${p.id}`, json("DELETE")))}>Delete</button>
          </div>
        </>
      )}
    </div>
  );
}
