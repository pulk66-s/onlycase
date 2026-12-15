"use client";

/* eslint-disable @next/next/no-img-element */

import { DayBars, Trend, type DayPoint } from "./charts";
import { useFlags } from "./flags";
import { Media } from "./media";
import { StudioStreaks } from "./streaks";
import { StudioPlans } from "./subscriptions";
import Link from "next/link";
import { useCallback, useEffect, useRef, useState, type CSSProperties } from "react";
import { HANDLE_RE, MAX_PHOTOS_PER_SERIES, MIN_PHOTOS_TO_PUBLISH, MIN_RATE, priceError } from "@/lib/creator-rules";
import { DEFAULT_TIERS, MAX_TIER_LABEL, MAX_TIERS, MIN_TIERS, TIER_PALETTE } from "@/lib/rarity";
import { customizedSteps } from "@/lib/opening-fx";
import { ATTESTATION_TEXT, MAX_ALIAS, MAX_DEPICTED } from "@/lib/model-releases";
import { useT } from "@/i18n/provider";
import { OpeningFxEditor } from "./fx-studio";
import type { TFunction } from "@/i18n/translate";
import { api, eur, pct, tierOf, type PityCfgInput, type Studio, type StudioCase, type StudioDepicted, type StudioPhoto, type StudioSeries, type TierDef } from "./types";

const json = (method: string, body?: unknown): RequestInit => ({ method, headers: { "Content-Type": "application/json" }, body: body === undefined ? undefined : JSON.stringify(body) });
const toCents = (v: string) => Math.round(parseFloat(v.replace(",", ".")) * 100);
const fromCents = (c: number) => (c / 100).toFixed(2);
const statusLabel = (t: TFunction, status: string) => (status === "LIVE" ? t("Live") : status === "SUSPENDED" ? t("Suspended") : status === "IN_REVIEW" ? t("In review") : t("Draft"));
const photosLabel = (t: TFunction, n: number) => t.plural(n, { one: "{n} photo", other: "{n} photos" });

export function StudioView({ toast, onOpenCreator }: { toast: (m: string) => void; onOpenCreator: (handle: string) => void }) {
  const t = useT();
  const flags = useFlags();
  const [studio, setStudio] = useState<Studio | null>(null);
  const [selected, setSelected] = useState<string | null>(null);
  const [dashOpen, setDashOpen] = useState(false);

  const load = useCallback(async () => {
    try { setStudio(await api<Studio>("/api/creator")); } catch (e) { toast((e as Error).message); }
  }, [toast]);
  useEffect(() => { queueMicrotask(() => void load()); }, [load]);

  const run = useCallback(async (fn: () => Promise<unknown>, ok?: string) => {
    try { await fn(); if (ok) toast(ok); await load(); return true; } catch (e) { toast((e as Error).message); return false; }
  }, [load, toast]);

  if (!studio) return <p className="section note">{t("Loading…")}</p>;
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
            {flags.kycVerification && <KycStatus c={c} run={run} load={load} />}
          </div>
        </section>

        <section className="section">
          <div className="kpis">
            <div className="kpi"><b>{studio.series.length}</b><span>{t.plural(studio.series.length, { one: "collection", other: "collections" })}</span></div>
            <div className="kpi"><b>{sales}</b><span>{t.plural(sales, { one: "purchase", other: "purchases" })}</span></div>
            <div className="kpi"><b>{eur(total)}</b><span>{t("your share ({pct}% excl. VAT)", { pct: c.revenueShareBps / 100 })}</span></div>
          </div>
          <p className="note">{t("Payouts are not connected yet: this amount is indicative.")}</p>
          <details className="mobile-only" onToggle={(e) => setDashOpen((e.target as HTMLDetailsElement).open)}>
            <summary>{t("Sales dashboard")}</summary>
            {dashOpen && <CreatorDashboard />}
          </details>
          <div className="row" style={{ marginTop: 12 }}>
            <button className="btn btn-outline btn-sm" onClick={() => onOpenCreator(c.handle)}>{t("My public page")}</button>
            <button className="btn btn-outline btn-sm danger" onClick={() => {
              if (window.confirm(t("Switch back to a regular account? Your drops will be taken off sale. Collections already obtained by buyers remain intact."))) {
                void run(() => api("/api/creator/disable", json("POST")), t("Switched back to a regular account"));
                setSelected(null);
              }
            }}>{t("Switch to a regular account")}</button>
          </div>
          <label className="check" style={{ marginTop: 12 }}>
            <input type="checkbox" checked={c.publicPage} onChange={(e) => void run(() => api("/api/creator/public-page", json("PUT", { enabled: e.target.checked })), e.target.checked ? t("Public page switched on") : t("Public page switched off"))} />
            <span>{t("Public web page, visible without an account and on search engines (name, bio, collections and prices: never your photos).")} {c.publicPage && <a href={`/creators/${c.handle}`} target="_blank" rel="noopener">{t("See it")}</a>}</span>
          </label>
        </section>

        <section className="section">
          <h2>{t("My collections")}</h2>
          <NewSeries run={run} onCreated={setSelected} />
          <div className="serlist">
            {studio.series.length === 0 && <p className="note">{t("Create your first collection: add photos, pick their rarities, set the drop prices, publish.")}</p>}
            {studio.series.map((s) => (
              <button key={s.id} className={`sercard${s.id === selected ? " on" : ""}`} onClick={() => setSelected(s.id)}>
                <div className="cover">{s.coverUrl ? <img src={s.coverUrl} alt="" /> : <span>{s.title.slice(0, 1)}</span>}</div>
                <div>
                  <b>{s.title}</b>
                  <p className="note">{photosLabel(t, s.photos.filter((p) => !p.isBonus).length)} · {t.plural(s.cases.length, { one: "{n} drop", other: "{n} drops" })}</p>
                  <span className={`status ${s.status === "LIVE" ? "ok" : s.status === "SUSPENDED" ? "ko" : "draft"}`}>{statusLabel(t, s.status)}</span>
                </div>
              </button>
            ))}
          </div>
        </section>

        <StudioPlans plans={studio.plans} series={studio.series} run={run} />
        <StudioStreaks streaks={studio.streaks} series={studio.series} run={run} />
      </aside>

      <div className="studio-main">
        {series ? (
          <SeriesEditor key={series.id} s={series} kyc={c.kycVerified || !flags.kycVerification} run={run} onBack={() => setSelected(null)} />
        ) : (
          <div className="desktop-only">
            <CreatorDashboard />
            <section className="section studio-empty">
              <h2>{t("Select a collection")}</h2>
              <p className="sub">{t("Pick a collection on the left to edit its photos, rarities, odds and drops — or create a new one.")}</p>
            </section>
          </div>
        )}
      </div>
    </div>
  );
}

/** Identity badge, and the button that sends the creator to the KYC provider's page. Back from it, the outcome is read at once. */
function KycStatus({ c, run, load }: { c: NonNullable<Studio["creator"]>; run: (fn: () => Promise<unknown>, ok?: string) => Promise<boolean>; load: () => Promise<void> }) {
  const t = useT();
  const pending = c.kycStatus === "PENDING";
  useEffect(() => {
    if (!pending) return;
    api<{ kycStatus: string | null }>("/api/creator/kyc/refresh", json("POST")).then((r) => { if (r.kycStatus !== "PENDING") void load(); }).catch(() => {});
  }, [pending, load]);

  if (c.kycVerified) return <span className="status ok">{t("✓ Identity verified")}</span>;
  const label = pending ? t("Identity verification in progress") : c.kycStatus === "DECLINED" ? t("Identity verification declined") : c.kycStatus === "EXPIRED" ? t("Identity verification expired") : t("Identity not verified");
  return (
    <>
      <span className={`status ${pending ? "draft" : "ko"}`}>{label}</span>
      {c.kycAvailable && (
        <button className="btn btn-sm" style={{ marginTop: 8 }} onClick={() => void run(async () => {
          window.location.assign((await api<{ url: string }>("/api/creator/kyc", json("POST"))).url);
        })}>{pending ? t("Continue the verification") : c.kycStatus ? t("Try again") : t("Verify my identity")}</button>
      )}
    </>
  );
}

function BecomeCreator({ existing, run }: { existing: Studio["creator"]; run: (fn: () => Promise<unknown>, ok?: string) => Promise<boolean> }) {
  const t = useT();
  const [handle, setHandle] = useState("");
  const [name, setName] = useState(existing?.displayName ?? "");
  const [bio, setBio] = useState(existing?.bio ?? "");
  const [terms, setTerms] = useState(false);
  const [tried, setTried] = useState(false);
  // Said in words rather than a greyed-out button: some mobile browsers don't show the native form hints.
  const problems = [
    !existing && !HANDLE_RE.test(handle) && t("Public handle: 3 to 24 characters, only a-z, 0-9 and _."),
    (name.trim().length < 2 || name.trim().length > 40) && t("Display name: 2 to 40 characters."),
    !terms && t("Tick the box to accept the creator terms."),
  ].filter(Boolean) as string[];
  return (
    <section className="section">
      <div className="eyebrow">{t("Creator studio")}</div>
      <h1>{existing ? t("Reactivate my creator account") : t("Become a creator")}</h1>
      <p className="sub">
        {t("Publish your own photo collections: you choose the rarity of each photo and the price of each drop, and members open cases to collect them. You can switch back to a regular account at any time.")}
        {existing && <> {t("Your old drops stay disabled until you reactivate them.")}</>}
      </p>
      <form className="auth-form" noValidate onSubmit={(e) => { e.preventDefault(); setTried(true); if (problems.length) return; void run(() => api("/api/creator/enable", json("POST", { handle: existing ? existing.handle : handle, displayName: name, bio: bio || null, acceptTerms: terms })), t("Creator account activated ✓")); }}>
        {!existing && (
          <label>{t("Public handle")}<input type="text" required pattern="[a-z0-9_]{3,24}" value={handle} onChange={(e) => setHandle(e.target.value.toLowerCase())} /><small>{t("3 to 24 characters: a-z, 0-9, _ — permanent")}</small></label>
        )}
        <label>{t("Display name")}<input type="text" required minLength={2} maxLength={40} value={name} onChange={(e) => setName(e.target.value)} /></label>
        <label>{t("Bio (optional)")}<textarea maxLength={300} rows={3} value={bio} onChange={(e) => setBio(e.target.value)} /></label>
        <label className="check"><input type="checkbox" checked={terms} onChange={(e) => setTerms(e.target.checked)} />
          <span>{t("I have read and accept the")} <Link href="/legal/conditions-createurs" target="_blank">{t("creator terms")}</Link>{t(": I am an adult, I hold the rights to my content, and all people depicted are adults and consenting.")}</span>
        </label>
        {tried && problems.length > 0 && (
          <div className="auth-msg error" role="alert">{problems.map((p) => <div key={p}>{p}</div>)}</div>
        )}
        <button className="btn btn-primary" type="submit">{existing ? t("Reactivate") : t("Enable creator mode")}</button>
      </form>
    </section>
  );
}

function NewSeries({ run, onCreated }: { run: (fn: () => Promise<unknown>) => Promise<boolean>; onCreated: (id: string) => void }) {
  const t = useT();
  const [title, setTitle] = useState("");
  return (
    <form className="row" onSubmit={(e) => {
      e.preventDefault();
      void run(async () => { const r = await api<{ id: string }>("/api/creator/series", json("POST", { title })); setTitle(""); onCreated(r.id); });
    }}>
      <input type="text" required minLength={2} maxLength={60} placeholder={t("New collection title")} value={title} onChange={(e) => setTitle(e.target.value)} />
      <button className="btn btn-primary btn-sm" type="submit">{t("+ Create")}</button>
    </form>
  );
}

type Run = (fn: () => Promise<unknown>, ok?: string) => Promise<boolean>;
const fmtPct = (n: number) => String(Math.round(n * 100) / 100);
const parsePct = (v: string) => parseFloat(v.replace(",", "."));

/** True when the collection uses anything beyond the basics: the simple view would hide it, so we start in the full view. Per-photo rarities are not "custom": the simple view handles them with the default rarities. */
function isCustomized(s: StudioSeries) {
  return (
    s.photos.some((p) => p.isBonus) || s.cases.length > 1 || !!s.description || !!s.coverUrl || s.cases.some((c) => !!c.coverUrl) ||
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
  const t = useT();
  const flags = useFlags();
  const drop = s.cases[0];
  const [title, setTitle] = useState(s.title);
  const [price, setPrice] = useState(fromCents(drop?.priceCents ?? 299));
  const [attest, setAttest] = useState(false);
  const [people, setPeople] = useState(() => initialPeople(s.depicted));
  const certified = flags.modelReleases ? peopleReady(people) : attest;
  const [uploading, setUploading] = useState<string | null>(null);
  const fileRef = useRef<HTMLInputElement>(null);

  const drawable = s.photos.length;
  const counts: Record<string, number> = {};
  for (const p of s.photos) counts[p.rarity] = (counts[p.rarity] ?? 0) + 1;
  const priceCents = toCents(price);
  const bundleCents = Math.round(priceCents * 10 * 0.9); // 10% off the bundle of 10
  const priceErr = priceError(priceCents, bundleCents, t);
  const missing = [
    drawable < MIN_PHOTOS_TO_PUBLISH && t.plural(MIN_PHOTOS_TO_PUBLISH - drawable, { one: "add {n} more photo (at least {min})", other: "add {n} more photos (at least {min})" }, { min: MIN_PHOTOS_TO_PUBLISH }),
    priceErr,
    !kyc && t("verify your identity"),
    !certified && (flags.modelReleases ? t("list the people depicted below") : t("certify your rights below")),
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
    await run(async () => {}, fail ? undefined : t.plural(done, { one: "{n} file uploaded ✓", other: "{n} files uploaded ✓" }));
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
          <button className="auth-link mobile-only" onClick={onBack}>{t("← My collections")}</button>
          <div className="row between">
            <h2>{t("New collection")}</h2>
            <span className="status draft">{t("Draft")}</span>
          </div>
          <div className="row">
            <input type="text" value={title} maxLength={60} minLength={2} aria-label={t("Title")} placeholder={t("Collection title")} onChange={(e) => setTitle(e.target.value)} />
            <button className="btn btn-outline btn-sm" disabled={title.trim().length < 2 || title === s.title} onClick={() => run(() => api(`/api/creator/series/${s.id}`, json("PATCH", { title })), t("Saved"))}>{t("Save")}</button>
          </div>
        </section>

        <section className="section">
          <div className="row between">
            <h2>{t("Photos ({n}/{max})", { n: drawable, max: MAX_PHOTOS_PER_SERIES })}</h2>
            <input ref={fileRef} type="file" multiple accept="image/jpeg,image/png,image/webp" hidden onChange={(e) => { void upload(e.target.files); e.target.value = ""; }} />
            <button className="btn btn-primary btn-sm" disabled={!!uploading} onClick={() => fileRef.current?.click()}>{uploading ? t("Uploading {progress}…", { progress: uploading }) : t("+ Add photos")}</button>
          </div>
          <p className="note">{t("Set each photo's rarity: the rarer it is, the less often it is drawn. Photos of the same rarity have the same chance. JPEG, PNG or WebP, 12 MB max.")}</p>
          {drawable > 0 && (
            <ul className="simple-odds">
              {s.tiers.map((tr, i) => (counts[tr.key] ?? 0) > 0 && (
                <li key={tr.key} style={{ "--c": tr.color } as CSSProperties}>
                  <i className="dot" />{tr.label} <small>{photosLabel(t, counts[tr.key])} · {t("{pct}% of openings", { pct: fmtPct(s.suggested.ratesPercent[i] ?? 0) })}</small>
                </li>
              ))}
            </ul>
          )}
          <div className="photogrid">
            {s.photos.map((p) => <PhotoCard key={p.id} p={p} tiers={s.tiers} draft run={run} simple />)}
          </div>
        </section>

        <section className="section">
          <h2>{t("Price")}</h2>
          <div className="row">
            <label className="inline-label">{t("Price per opening (€)")}<input type="text" inputMode="decimal" value={price} onChange={(e) => setPrice(e.target.value)} /></label>
            <button className="btn btn-outline btn-sm" disabled={!!priceErr || (!!drop && toCents(price) === drop.priceCents)} onClick={() => run(savePrice, t("Price saved ✓"))}>{t("Save price")}</button>
          </div>
          {priceErr ? <p className="auth-msg error">{priceErr}</p> : <p className="note">{t("A bundle of 10 openings is offered at {price} (10% off).", { price: eur(bundleCents) })}</p>}
        </section>

        <section className="section">
          <h2>{t("Submit for review")}</h2>
          {flags.modelReleases ? <DepictedEditor rows={people} setRows={setPeople} /> : (
            <label className="check"><input type="checkbox" checked={attest} onChange={(e) => setAttest(e.target.checked)} />
              <span>{t("I certify that I hold all rights to these photos, and that all people depicted are adults and have given their written consent to this publication.")}</span>
            </label>
          )}
          {missing.length > 0 && <p className="note">{t("To submit: {list}.", { list: missing.join(", ") })}</p>}
          <div className="row" style={{ marginTop: 12 }}>
            <button className="btn btn-gold" disabled={missing.length > 0}
              onClick={() => run(async () => { await savePrice(); await api(`/api/creator/series/${s.id}/publish`, json("POST", publishBody(flags.modelReleases, people))); }, t("Collection submitted for review ✓"))}>{t("Submit for review")}</button>
            <button className="btn btn-outline btn-sm danger" onClick={() => { if (window.confirm(t("Delete this collection and its photos?"))) void run(async () => { await api(`/api/creator/series/${s.id}`, json("DELETE")); onBack(); }, t("Collection deleted")); }}>{t("Delete")}</button>
          </div>
        </section>

        <section className="section">
          <button className="btn btn-outline wide" onClick={onMore}>{t("More customization")}</button>
          <p className="note">{t("Cover and description, your own rarities, odds, guarantees, a bonus photo and custom opening effects.")}</p>
        </section>
      </div>
    </div>
  );
}

/* ---------- People depicted and model releases (flag modelReleases, docs/MODEL_RELEASES.md) ---------- */

type PersonRow = { key: string; id?: string; alias: string; isCreator: boolean; adult: boolean; consent: boolean };
let rowSeq = 0;
const newRow = (isCreator = false): PersonRow => ({ key: `new-${++rowSeq}`, alias: "", isCreator, adult: false, consent: false });
/** The people already listed, with their certifications unticked: each submission or added photo attests again. */
const initialPeople = (depicted: StudioDepicted[]): PersonRow[] =>
  depicted.length ? depicted.map((d) => ({ key: d.id, id: d.id, alias: d.alias, isCreator: d.isCreator, adult: false, consent: false })) : [newRow(true)];
const peopleReady = (rows: PersonRow[]) =>
  rows.length > 0 && rows.every((r) => r.alias.trim() && r.adult && r.consent) && rows.filter((r) => r.isCreator).length <= 1;
const peoplePayload = (rows: PersonRow[]) => rows.map(({ id, alias, isCreator, adult, consent }) => ({ id, alias: alias.trim(), isCreator, adult, consent }));
const publishBody = (withPeople: boolean, rows: PersonRow[]) => (withPeople ? { attestRights: true, depicted: peoplePayload(rows) } : { attestRights: true });

/** « Who is depicted? »: replaces the single certification checkbox while the flag is on. */
function DepictedEditor({ rows, setRows, live }: { rows: PersonRow[]; setRows: (f: (rows: PersonRow[]) => PersonRow[]) => void; live?: boolean }) {
  const t = useT();
  const set = (key: string, patch: Partial<PersonRow>) => setRows((rs) => rs.map((r) => (r.key === key ? { ...r, ...patch } : patch.isCreator ? { ...r, isCreator: false } : r)));
  return (
    <div className="depicted">
      <h3>{t("Who is depicted?")}</h3>
      <p className="note">{live
        ? t("Before adding photos, confirm who appears in them: list every person who can be recognized, you included, and certify again for each one.")
        : t("List every person who can be recognized in these photos, you included. Each one must be an adult and have agreed in writing.")}</p>
      {rows.map((r) => (
        <div key={r.key} className="depicted-row">
          <input type="text" value={r.alias} maxLength={MAX_ALIAS} placeholder={t("Alias or name")} aria-label={t("Alias or name")} onChange={(e) => set(r.key, { alias: e.target.value })} />
          <label className="check small"><input type="checkbox" checked={r.isCreator} onChange={(e) => set(r.key, { isCreator: e.target.checked })} /><span>{t("This is me")}</span></label>
          <label className="check small"><input type="checkbox" checked={r.adult} onChange={(e) => set(r.key, { adult: e.target.checked })} /><span>{t("Adult (18 or older)")}</span></label>
          <label className="check small"><input type="checkbox" checked={r.consent} onChange={(e) => set(r.key, { consent: e.target.checked })} /><span>{t("Gave written consent")}</span></label>
          {rows.length > 1 && <button className="btn btn-outline btn-sm" onClick={() => setRows((rs) => rs.filter((x) => x.key !== r.key))}>{t("Remove")}</button>}
        </div>
      ))}
      {rows.length < MAX_DEPICTED && <button className="btn btn-outline btn-sm" onClick={() => setRows((rs) => [...rs, newRow()])}>{t("+ Add a person")}</button>}
      <p className="note">{t(ATTESTATION_TEXT)}</p>
    </div>
  );
}

/** Optional signed releases, one or more per person: stored encrypted, only moderators can open them. */
function ReleasesPanel({ s, run }: { s: StudioSeries; run: Run }) {
  const t = useT();
  const [busy, setBusy] = useState<string | null>(null);
  async function send(personId: string, file: File | undefined) {
    if (!file) return;
    setBusy(personId);
    const fd = new FormData();
    fd.append("file", file);
    await run(() => api(`/api/creator/series/${s.id}/depicted/${personId}/release`, { method: "POST", body: fd }), t("Release stored (encrypted) ✓"));
    setBusy(null);
  }
  return (
    <section className="section">
      <h2>{t("Signed releases")}</h2>
      <p className="note">{t("Optional: attach the release each person signed (PDF, JPEG or PNG, 10 MB max). It is encrypted as soon as it arrives; only a moderator can open it, with a reason, and every opening is recorded.")}</p>
      <ul className="depicted-releases">
        {s.depicted.map((d) => (
          <li key={d.id} className="row between">
            <span>{d.alias}{d.isCreator && ` (${t("that's you")})`} · {d.releases > 0 ? t.plural(d.releases, { one: "{n} release on file", other: "{n} releases on file" }) : t("no release yet")}</span>
            <label className="btn btn-outline btn-sm">
              {busy === d.id ? t("Sending…") : t("Attach a release")}
              <input type="file" hidden accept="application/pdf,image/jpeg,image/png" disabled={busy !== null} onChange={(e) => { void send(d.id, e.target.files?.[0]); e.target.value = ""; }} />
            </label>
          </li>
        ))}
      </ul>
    </section>
  );
}

/**
 * « Autoriser le combat de cartes »: the creator's consent to their photos being played in card combat (off by default).
 * Only the creator sees and switches it; switching it off takes the photos out of new games, without any loss for members.
 */
function CombatConsent({ s, run }: { s: StudioSeries; run: Run }) {
  const t = useT();
  return (
    <section className="section">
      <label className="check">
        <input type="checkbox" checked={s.combatAllowed}
          onChange={(e) => run(() => api(`/api/creator/series/${s.id}`, json("PATCH", { combatAllowed: e.target.checked })), e.target.checked ? t("Card combat allowed for this collection") : t("Card combat turned off for this collection"))} />
        <span><b>{t("Allow card combat")}</b></span>
      </label>
      <p className="note">{t("Members who own photos of this collection can play them in card combat against trainers (solo, nothing at stake, the same stats for every photo whatever its rarity). A photo is never damaged: only numbers change. Off by default; you can turn it off at any time, and the photos simply leave new games.")}</p>
    </section>
  );
}

function FullEditor({ s, kyc, run, onBack, onSimple }: { s: StudioSeries; kyc: boolean; run: Run; onBack: () => void; onSimple?: () => void }) {
  const t = useT();
  const flags = useFlags();
  const draft = s.status === "DRAFT";
  const live = s.status === "LIVE";
  const [title, setTitle] = useState(s.title);
  const [desc, setDesc] = useState(s.description ?? "");
  const [defaultRarity, setDefaultRarity] = useState(s.tiers[0]?.key ?? "");
  const [attest, setAttest] = useState(false);
  const [people, setPeople] = useState(() => initialPeople(s.depicted));
  const certified = flags.modelReleases ? peopleReady(people) : attest;
  /** Photos added to a live collection come with the people depicted, attested again (flag modelReleases). */
  const reattest = live && flags.modelReleases;
  const [uploading, setUploading] = useState<string | null>(null);
  const fileRef = useRef<HTMLInputElement>(null);
  const coverRef = useRef<HTMLInputElement>(null);

  const drawable = s.photos.filter((p) => !p.isBonus && !p.pending);
  const pending = s.photos.filter((p) => p.pending).length;
  const counts: Record<string, number> = {};
  for (const p of drawable) counts[p.rarity] = (counts[p.rarity] ?? 0) + 1;
  // After publication, a photo can only join a rarity that already has photos (the drop odds are locked).
  const addable = live ? s.tiers.filter((tr) => (counts[tr.key] ?? 0) > 0) : s.tiers;
  const uploadRarity = addable.some((tr) => tr.key === defaultRarity) ? defaultRarity : (addable[0]?.key ?? "");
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
      if (kind === "photos") { fd.append("title", f.name.replace(/\.[^.]+$/, "")); fd.append("rarity", uploadRarity || s.tiers[0].key); }
      if (kind === "photos" && reattest) fd.append("depicted", JSON.stringify(peoplePayload(people)));
      try { await api(`/api/creator/series/${s.id}/${kind}`, { method: "POST", body: fd }); done++; } catch (e) { fail++; window.alert(`${f.name}: ${(e as Error).message}`); }
    }
    setUploading(null);
    await run(async () => {}, fail ? undefined : live && kind === "photos" ? t.plural(done, { one: "{n} photo sent for review ✓", other: "{n} photos sent for review ✓" }) : t.plural(done, { one: "{n} file uploaded ✓", other: "{n} files uploaded ✓" }));
  }

  return (
    <div className="editor-cols">
      <div className="col-a">
      <section className="section">
        <button className="auth-link mobile-only" onClick={onBack}>{t("← My collections")}</button>
        <div className="row between">
          <h2>{s.title}</h2>
          <span className={`status ${draft || s.status === "IN_REVIEW" ? "draft" : "ok"}`}>{statusLabel(t, draft ? "DRAFT" : s.status === "IN_REVIEW" ? "IN_REVIEW" : "LIVE")}</span>
        </div>
        {onSimple && <button className="auth-link" onClick={onSimple}>{t("← Back to the simple view")}</button>}
        <div className="auth-form">
          <label>{t("Title")}<input type="text" value={title} maxLength={60} onChange={(e) => setTitle(e.target.value)} /></label>
          <label>{t("Description")}<textarea rows={2} maxLength={500} value={desc} onChange={(e) => setDesc(e.target.value)} /></label>
          <button className="btn btn-outline btn-sm" onClick={() => run(() => api(`/api/creator/series/${s.id}`, json("PATCH", { title, description: desc || null })), t("Saved"))}>{t("Save")}</button>
        </div>
        <div className="coverbox">
          <div className="cover big">{s.coverUrl ? <img src={s.coverUrl} alt={t("Cover")} /> : <span>{t("No cover")}</span>}</div>
          <div>
            <p className="note"><b>{t("Public")}</b> {t("cover shown in Explore: pick a non-explicit image.")}</p>
            <input ref={coverRef} type="file" accept="image/jpeg,image/png,image/webp" hidden onChange={(e) => { void upload(e.target.files, "cover"); e.target.value = ""; }} />
            <button className="btn btn-outline btn-sm" onClick={() => coverRef.current?.click()}>{s.coverUrl ? t("Change cover") : t("Add a cover")}</button>
          </div>
        </div>
      </section>

      {flags.combat && <CombatConsent s={s} run={run} />}

      <TiersEditor s={s} counts={counts} draft={draft} run={run} />

      <section className="section">
        <h2>{s.photos.some((p) => p.isBonus) ? t("Photos ({n} + 1 bonus/{max})", { n: drawable.length, max: MAX_PHOTOS_PER_SERIES }) : t("Photos ({n}/{max})", { n: drawable.length, max: MAX_PHOTOS_PER_SERIES })}</h2>
        {draft && s.reviewNote && <p className="auth-msg error" role="alert">{t("Sent back by a moderator: {note}", { note: s.reviewNote })}</p>}
        {live && s.reviewNote && <p className="auth-msg error" role="alert">{t("Photo refused by a moderator: {note}", { note: s.reviewNote })}</p>}
        <p className="sub">
          {draft ? t("Assign a rarity to each photo. Once submitted, the collection can no longer change.")
            : live ? t("Live collection: you can add photos to the rarities that already have some. A moderator checks each new photo before it enters the draw; the drop odds don't change.")
            : t("Submitted or published collection: photos and rarities are locked (titles can still be edited).")}
        </p>
        {live && pending > 0 && <p className="note">{t.plural(pending, { one: "{n} photo waiting for review.", other: "{n} photos waiting for review." })}</p>}
        {reattest && <DepictedEditor rows={people} setRows={setPeople} live />}
        {(draft || live) && (
          <div className="row">
            <label className="inline-label">{draft ? t("Default rarity") : t("Rarity")}
              <select value={uploadRarity} onChange={(e) => setDefaultRarity(e.target.value)}>
                {addable.map((tr) => <option key={tr.key} value={tr.key}>{tr.label}</option>)}
              </select>
            </label>
            <input ref={fileRef} type="file" multiple accept="image/jpeg,image/png,image/webp,image/gif,video/mp4,video/webm" hidden onChange={(e) => { void upload(e.target.files, "photos"); e.target.value = ""; }} />
            <button className="btn btn-primary btn-sm" disabled={!!uploading || (reattest && !certified)} onClick={() => fileRef.current?.click()}>{uploading ? t("Uploading {progress}…", { progress: uploading }) : t("+ Add photos")}</button>
          </div>
        )}
        <div className="photogrid">
          {s.photos.map((p) => <PhotoCard key={p.id} p={p} tiers={s.tiers} addable={addable} draft={draft} run={run} />)}
        </div>
        {s.photos.length === 0 && <p className="note">{t("No photos yet (JPEG, PNG or WebP, 12 MB max, re-encoded without metadata).")}</p>}
      </section>

      {flags.modelReleases && s.depicted.length > 0 && <ReleasesPanel s={s} run={run} />}

      </div>
      <div className="col-b">
      <section className="section">
        <h2>{t("Drops on sale")}</h2>
        <p className="sub">{t("Each drop has its own price")} <b>{t("and its own odds")}</b>{t(": for example, offer a standard drop and a more generous premium one. Members buy whichever they like. Prices can be changed at any time; odds are locked after the first purchase.")}</p>
        {s.cases.map((c) => <CaseEditor key={c.id} tiers={s.tiers} counts={counts} suggested={s.suggested} c={c} series={s} run={run} />)}
        <CaseEditor key={`new-${s.tiers.map((tr) => tr.key).join()}`} tiers={s.tiers} counts={counts} suggested={s.suggested} seriesId={s.id} run={run} />
      </section>

      {draft ? (
        <section className="section">
          <h2>{t("Submit for review")}</h2>
          <ul className="checklist">
            <li className={ready.photos ? "ok" : ""}>{ready.photos ? "✓" : "○"} {t("At least {min} photos to collect ({n}/{min})", { min: MIN_PHOTOS_TO_PUBLISH, n: drawable.length })}</li>
            <li className={ready.cases ? "ok" : ""}>{ready.cases ? "✓" : "○"} {t("At least one drop with its price")}</li>
            <li className={ready.rates ? "ok" : ""}>{ready.rates ? "✓" : "○"} {t("Rates consistent with the photos")}{issues.length > 0 && <> — {issues[0]}</>}</li>
            {flags.kycVerification && <li className={ready.kyc ? "ok" : ""}>{ready.kyc ? "✓" : "○"} {t("Identity verified")}</li>}
          </ul>
          {flags.modelReleases ? <DepictedEditor rows={people} setRows={setPeople} /> : (
            <label className="check"><input type="checkbox" checked={attest} onChange={(e) => setAttest(e.target.checked)} />
              <span>{t("I certify that I hold all rights to these photos, and that all people depicted are adults and have given their written consent to this publication.")}</span>
            </label>
          )}
          <div className="row" style={{ marginTop: 12 }}>
            <button className="btn btn-gold" disabled={!certified || !ready.photos || !ready.cases || !ready.kyc || !ready.rates}
              onClick={() => run(() => api(`/api/creator/series/${s.id}/publish`, json("POST", publishBody(flags.modelReleases, people))), t("Collection submitted for review ✓"))}>{t("Submit for review")}</button>
            <button className="btn btn-outline btn-sm danger" onClick={() => { if (window.confirm(t("Delete this collection and its photos?"))) void run(async () => { await api(`/api/creator/series/${s.id}`, json("DELETE")); onBack(); }, t("Collection deleted")); }}>{t("Delete")}</button>
          </div>
        </section>
      ) : (
        <section className="section">
          <p className="note">{s.status === "IN_REVIEW" ? t("Submitted: a moderator is reviewing this collection. It goes on sale once approved.") : live ? t("Live collection: you can add photos in the Photos section; rarities and odds stay locked.") : t("Live collection. To change photos or rarities, create a new collection.")}</p>
          {s.status === "IN_REVIEW" && (
            <button className="btn btn-outline btn-sm" style={{ marginTop: 10 }} onClick={() => { if (window.confirm(t("Withdraw this collection from review? It goes back to draft so you can change it, then submit it again."))) void run(() => api(`/api/creator/series/${s.id}/publish`, json("DELETE")), t("Collection back to draft")); }}>{t("Withdraw from review")}</button>
          )}
        </section>
      )}
      </div>
    </div>
  );
}

/** Collection rarities: name, color, shards per duplicate, order (most common to rarest). */
function TiersEditor({ s, counts, draft, run }: { s: StudioSeries; counts: Record<string, number>; draft: boolean; run: Run }) {
  const t = useT();
  const [tiers, setTiers] = useState<TierDef[]>(s.tiers);
  const dirty = JSON.stringify(tiers) !== JSON.stringify(s.tiers);
  const upd = (i: number, patch: Partial<TierDef>) => setTiers((cur) => cur.map((x, j) => (j === i ? { ...x, ...patch } : x)));
  const move = (i: number, d: -1 | 1) => setTiers((cur) => { const n = [...cur]; [n[i], n[i + d]] = [n[i + d], n[i]]; return n; });
  const add = () => setTiers((cur) => [...cur, { key: "", label: t("Rarity {n}", { n: cur.length + 1 }), color: TIER_PALETTE[cur.length % TIER_PALETTE.length], shards: 100 }]);
  const remove = (i: number) => setTiers((cur) => cur.filter((_, j) => j !== i));

  async function save() {
    // Photos of deleted rarities move to the neighbouring rarity.
    const kept = new Set(tiers.map((tr) => tr.key));
    const reassign: Record<string, string> = {};
    for (const o of s.tiers) {
      if (kept.has(o.key)) continue;
      if ((counts[o.key] ?? 0) + s.photos.filter((p) => p.isBonus && p.rarity === o.key).length > 0) {
        const idx = s.tiers.findIndex((x) => x.key === o.key);
        const target = [...s.tiers.slice(0, idx).reverse(), ...s.tiers.slice(idx + 1)].find((x) => kept.has(x.key));
        if (!target) { window.alert(t("Keep at least one existing rarity to move the photos into.")); return; }
        reassign[o.key] = target.key;
      }
    }
    if (Object.keys(reassign).length && !window.confirm(t("Photos of deleted rarities will move to the neighbouring rarity. Continue?"))) return;
    const sizeOrOrderChanged = tiers.length !== s.tiers.length || tiers.some((tr, i) => tr.key !== s.tiers[i]?.key);
    if (sizeOrOrderChanged && s.cases.length > 0 && !window.confirm(t("Changing the number or order of rarities resets the drop odds to their suggested values. Continue?"))) return;
    await run(() => api(`/api/creator/series/${s.id}/rarities`, json("PUT", { tiers, reassign })), t("Rarities saved ✓"));
  }

  return (
    <section className="section">
      <h2>{t("Rarities")}</h2>
      <p className="sub">
        {draft
          ? t("Create your own rarities ({min} to {max}): name, color, and shards earned when a duplicate is drawn (shards are spent to craft free case openings; a case costs ten average duplicates). Rank them from most common to rarest: the last one triggers the maximum effects on opening.", { min: MIN_TIERS, max: MAX_TIERS })
          : t("Rarities locked (published collection).")}
      </p>
      <div className="tierlist">
        {tiers.map((tr, i) => (
          <div key={tr.key || `new-${i}`} className="tierrow" style={{ "--c": tr.color } as CSSProperties}>
            <input type="color" value={tr.color} disabled={!draft} onChange={(e) => upd(i, { color: e.target.value })} aria-label={t("Color")} />
            <input type="text" value={tr.label} maxLength={MAX_TIER_LABEL} disabled={!draft} onChange={(e) => upd(i, { label: e.target.value })} aria-label={t("Rarity name")} />
            <label className="inline-label tiny">{t("Shards")}<input type="number" min={1} max={10000} value={tr.shards} disabled={!draft} onChange={(e) => upd(i, { shards: Math.max(1, Math.round(Number(e.target.value) || 1)) })} /></label>
            <span className="tiercount">{tr.key ? (counts[tr.key] ?? 0) : 0} 📷</span>
            {draft && (
              <span className="tierbtns">
                <button className="iconbtn" disabled={i === 0} onClick={() => move(i, -1)} aria-label={t("Move up")}>↑</button>
                <button className="iconbtn" disabled={i === tiers.length - 1} onClick={() => move(i, 1)} aria-label={t("Move down")}>↓</button>
                <button className="iconbtn danger" disabled={tiers.length <= MIN_TIERS} onClick={() => remove(i)} aria-label={t("Delete")}>✕</button>
              </span>
            )}
          </div>
        ))}
      </div>
      {draft && (
        <div className="row" style={{ marginTop: 10 }}>
          <button className="btn btn-outline btn-sm" disabled={tiers.length >= MAX_TIERS} onClick={add}>{t("+ Add a rarity")}</button>
          <button className="btn btn-primary btn-sm" disabled={!dirty} onClick={save}>{t("Save rarities")}</button>
          {dirty && <button className="auth-link" onClick={() => setTiers(s.tiers)}>{t("Cancel")}</button>}
        </div>
      )}
    </section>
  );
}

/** Drop editor: name, price, odds per rarity and pity. Without `c`, creates a new drop. */
/** The drop's own image (flag `caseCovers`): shown wherever the drop is, instead of the collection's cover. */
function CaseImage({ c, seriesCoverUrl, run }: { c: StudioCase; seriesCoverUrl: string | null; run: Run }) {
  const t = useT();
  const flags = useFlags();
  const ref = useRef<HTMLInputElement>(null);
  // Flag off: only a drop that already has an image shows the block, so its creator can still take it down.
  if (!flags.caseCovers && !c.coverUrl) return null;
  const shown = c.coverUrl ?? seriesCoverUrl;
  const upload = (file: File | undefined) => {
    if (!file) return;
    const fd = new FormData();
    fd.append("file", file);
    void run(() => api(`/api/creator/cases/${c.id}/cover`, { method: "POST", body: fd }), t("Drop image saved ✓"));
  };
  return (
    <div className="coverbox">
      <div className="cover big">{shown ? <img src={shown} alt={t("Drop image")} /> : <span>{t("No cover")}</span>}</div>
      <div>
        <p className="note"><b>{t("Public")}</b> {c.coverUrl ? t("image of this drop, shown instead of the collection's cover: pick a non-explicit image.") : t("this drop shows the collection's cover. Give it its own image (a portrait, a profile picture…): pick a non-explicit image.")}</p>
        <input ref={ref} type="file" accept="image/jpeg,image/png,image/webp" hidden onChange={(e) => { upload(e.target.files?.[0]); e.target.value = ""; }} />
        <div className="row">
          {flags.caseCovers && <button className="btn btn-outline btn-sm" onClick={() => ref.current?.click()}>{c.coverUrl ? t("Change the drop image") : t("Add a drop image")}</button>}
          {c.coverUrl && <button className="auth-link" onClick={() => void run(() => api(`/api/creator/cases/${c.id}/cover`, json("DELETE")), t("Back to the collection's cover"))}>{t("Use the collection's cover")}</button>}
        </div>
      </div>
    </div>
  );
}

function CaseEditor({ tiers, counts, suggested, c, series, seriesId, run }: {
  tiers: TierDef[]; counts: Record<string, number>; suggested: StudioSeries["suggested"]; c?: StudioCase; series?: StudioSeries; seriesId?: string; run: Run;
}) {
  const t = useT();
  const [fxOpen, setFxOpen] = useState(false);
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
  const priceErr = priceError(toCents(price), toCents(bundle), t);
  const midTiers = tiers.map((tr, i) => ({ tr, i })).filter(({ i }) => i >= 1 && i <= tiers.length - 2);
  const warnings = tiers.flatMap((tr, i) => {
    const n = counts[tr.key] ?? 0, r = nums[i] ?? 0;
    if (n > 0 && r / 100 < MIN_RATE) return [t.plural(n, { one: "\"{label}\" has 1 photo but a rate too low: it would never drop.", other: "\"{label}\" has {n} photos but a rate too low: they would never drop." }, { label: tr.label })];
    if (n === 0 && r > 0) return [t("\"{label}\" has a rate but no photos.", { label: tr.label })];
    return [];
  });
  const pity: PityCfgInput = { topHard: hardOn ? Number(hard) : null, guaranteeEvery: everyOn && midTiers.length > 0 ? Number(every) : null, guaranteeFrom: Math.min(Math.max(1, from), Math.max(1, tiers.length - 2)) };
  const valid = !priceErr && name.trim().length >= 2 && (locked || sumOk);

  const save = () => run(async () => {
    const body = { name, priceCents: toCents(price), bundlePriceCents: toCents(bundle), ...(locked ? {} : { rates: nums, pity }) };
    if (c) await api(`/api/creator/cases/${c.id}`, json("PATCH", body));
    else { await api(`/api/creator/series/${seriesId}/cases`, json("POST", body)); setName(""); }
  }, c ? t("Drop updated ✓") : t("Drop added ✓"));

  return (
    <div className={`caserow${c && !c.active ? " off" : ""}${c ? "" : " new"}`}>
      <div className="row">
        <input type="text" value={name} maxLength={60} placeholder={c ? t("Drop name") : t("New drop — name (e.g. Premium drop)")} onChange={(e) => setName(e.target.value)} aria-label={t("Drop name")} />
        {c && <label className="check small"><input type="checkbox" checked={c.active} onChange={(e) => run(() => api(`/api/creator/cases/${c.id}`, json("PATCH", { active: e.target.checked })), e.target.checked ? t("Drop on sale") : t("Drop taken off sale"))} />{t("On sale")}</label>}
      </div>
      <div className="row">
        <label className="inline-label">{t("Price ×1 (€)")}<input type="text" inputMode="decimal" value={price} onChange={(e) => setPrice(e.target.value)} /></label>
        <label className="inline-label">{t("Price ×10 (€)")}<input type="text" inputMode="decimal" value={bundle} onChange={(e) => setBundle(e.target.value)} /></label>
      </div>
      {priceErr && <p className="auth-msg error">{priceErr}</p>}
      {c && <CaseImage c={c} seriesCoverUrl={series?.coverUrl ?? null} run={run} />}

      <div className="ratebox">
        <div className="row between">
          <b>{t("Odds")}</b>
          <span className={`sum ${sumOk ? "ok" : "ko"}`}>{t("Total {pct}%", { pct: fmtPct(sum) })}</span>
        </div>
        {tiers.map((tr, i) => (
          <div key={tr.key} className="rateedit" style={{ "--c": tr.color } as CSSProperties}>
            <span className="rname"><i className="dot" />{tr.label} <small>{photosLabel(t, counts[tr.key] ?? 0)}</small></span>
            <div className="rbar"><i style={{ width: `${Math.min(100, Math.max(0, nums[i] || 0))}%` }} /></div>
            <span className="pctin"><input type="text" inputMode="decimal" value={rates[i] ?? ""} disabled={locked} onChange={(e) => setRates((r) => r.map((x, j) => (j === i ? e.target.value : x)))} aria-label={t("Rate {label}", { label: tr.label })} />%</span>
          </div>
        ))}
        {!locked && (
          <div className="row">
            <button className="btn btn-outline btn-sm" onClick={() => setRates(suggested.ratesPercent.map(fmtPct))}>{t("Auto-suggest")}</button>
            <button className="auth-link" onClick={() => { const rest = nums.slice(0, -1).reduce((a, b) => a + (Number.isFinite(b) ? b : 0), 0); setRates((r) => r.map((x, j) => (j === r.length - 1 ? fmtPct(Math.max(0, 100 - rest)) : x))); }}>{t("Fill the last one to 100%")}</button>
          </div>
        )}
        {locked && <p className="note">{t("This drop already has purchases: its odds are locked. To change them, create a new drop.")}</p>}
      </div>

      <div className="ratebox">
        <b>{t("Guarantees (pity)")}</b>
        <label className="check small"><input type="checkbox" checked={hardOn} disabled={locked} onChange={(e) => setHardOn(e.target.checked)} />
          {t("“{label}” guaranteed at opening #", { label: tiers[tiers.length - 1]?.label ?? "" })} <input type="number" min={10} max={1000} value={hard} disabled={locked || !hardOn} onChange={(e) => setHard(e.target.value)} className="tinyinput" /></label>
        {midTiers.length > 0 ? (
          <label className="check small"><input type="checkbox" checked={everyOn} disabled={locked} onChange={(e) => setEveryOn(e.target.checked)} />
            {t("At least")}
            <select value={Math.min(Math.max(1, from), tiers.length - 2)} disabled={locked || !everyOn} onChange={(e) => setFrom(Number(e.target.value))}>
              {midTiers.map(({ tr, i }) => <option key={tr.key} value={i}>{tr.label}</option>)}
            </select>
            {t("guaranteed every")} <input type="number" min={2} max={1000} value={every} disabled={locked || !everyOn} onChange={(e) => setEvery(e.target.value)} className="tinyinput" /> {t("openings")}</label>
        ) : <p className="note">{t("No intermediate guarantee possible with {n} rarities.", { n: tiers.length })}</p>}
      </div>

      {c && series && (
        <div className="ratebox fxs-entry">
          <div className="row between">
            <b>{t("Opening effects")}</b>
            <span className={`status ${c.openingFx ? "ok" : "draft"}`}>{c.openingFx ? t.plural(customizedSteps(c.openingFx), { one: "{n} custom step", other: "{n} custom steps" }) : t("Platform effects")}</span>
          </div>
          <p className="note">{t("Design your own visuals and sounds for each step of the opening: charge, rarity steps, suspense, opening, reveal… Cosmetic only: it can change at any time, even on sale.")}</p>
          <button className="btn btn-outline btn-sm" onClick={() => setFxOpen(true)}>✨ {t("Customize the opening (advanced)")}</button>
          {fxOpen && (
            <OpeningFxEditor c={c} series={series} onClose={() => setFxOpen(false)}
              onSave={(openingFx) => run(() => api(`/api/creator/cases/${c.id}`, json("PATCH", { openingFx })), t("Opening effects saved ✓"))} />
          )}
        </div>
      )}
      {[...warnings, ...(c?.issues ?? [])].filter((m, i, a) => a.indexOf(m) === i).map((m) => <p key={m} className="auth-msg error">{m}</p>)}
      <div className="row">
        <button className="btn btn-primary btn-sm" disabled={!valid} onClick={save}>{c ? t("Save") : t("+ Add this drop")}</button>
        {c && c.purchases === 0 && <button className="auth-link danger" onClick={() => run(() => api(`/api/creator/cases/${c.id}`, json("DELETE")))}>{t("Delete")}</button>}
      </div>
      {c && <p className="note">{t.plural(c.purchases, { one: "{n} purchase", other: "{n} purchases" })} · {t.plural(c.openings, { one: "{n} opening", other: "{n} openings" })} · {t("{amount} collected", { amount: eur(c.grossCents) })} · {t("your share {amount}", { amount: eur(c.creatorShareCents) })}</p>}
    </div>
  );
}

function PhotoCard({ p, tiers, addable, draft, run, simple }: { p: StudioPhoto; tiers: TierDef[]; addable?: TierDef[]; draft: boolean; run: Run; simple?: boolean }) {
  const t = useT();
  const [title, setTitle] = useState(p.title);
  const tier = tierOf(tiers, p.rarity);
  const patch = (body: object) => run(() => api(`/api/creator/photos/${p.id}`, json("PATCH", body)));
  return (
    <div className={`pcard${p.isBonus ? " bonus" : ""}`} style={{ "--c": tier.color } as CSSProperties}>
      <div className="pimg"><Media src={p.imageUrl} kind={p.kind} alt={p.title} thumb />{p.hidden && <span className="removed-tag" title={t("Taken down by a moderator")}>{t("Removed")}</span>}{p.pending && <span className="pending-tag" title={t("A moderator checks it before it enters the draw")}>{t("Awaiting review")}</span>}{!simple && <span className="rtag">{p.isBonus ? t("Bonus") : tier.label}</span>}</div>
      <input type="text" value={title} maxLength={60} onChange={(e) => setTitle(e.target.value)} onBlur={() => title !== p.title && patch({ title })} aria-label={t("Title")} />
      {!simple && (
        <label className="check small" title={t("Shown blurred on the case page to tempt buyers (the sharp photo is never sent)")}>
          <input type="checkbox" checked={p.isPreview} disabled={p.hidden || p.pending} onChange={(e) => patch({ isPreview: e.target.checked })} />{t("Teaser (blurred)")}
        </label>
      )}
      {draft && simple && (
        <>
          <select value={p.rarity} onChange={(e) => patch({ rarity: e.target.value })} aria-label={t("Rarity")}>
            {tiers.map((tr) => <option key={tr.key} value={tr.key}>{tr.label}</option>)}
          </select>
          <div className="row between"><span /><button className="auth-link danger" onClick={() => run(() => api(`/api/creator/photos/${p.id}`, json("DELETE")))}>{t("Delete")}</button></div>
        </>
      )}
      {p.pending && (
        <>
          <select value={p.rarity} onChange={(e) => patch({ rarity: e.target.value })} aria-label={t("Rarity")}>
            {(addable ?? tiers).map((tr) => <option key={tr.key} value={tr.key}>{tr.label}</option>)}
          </select>
          <div className="row between"><span /><button className="auth-link danger" onClick={() => run(() => api(`/api/creator/photos/${p.id}`, json("DELETE")))}>{t("Delete")}</button></div>
        </>
      )}
      {draft && !simple && (
        <>
          <select value={p.rarity} disabled={p.isBonus} onChange={(e) => patch({ rarity: e.target.value })} aria-label={t("Rarity")}>
            {tiers.map((tr) => <option key={tr.key} value={tr.key}>{tr.label}</option>)}
          </select>
          <div className="row between">
            <label className="check small"><input type="checkbox" checked={p.isBonus} onChange={(e) => patch({ isBonus: e.target.checked })} />{t("Bonus")}</label>
            <button className="auth-link danger" onClick={() => run(() => api(`/api/creator/photos/${p.id}`, json("DELETE")))}>{t("Delete")}</button>
          </div>
        </>
      )}
    </div>
  );
}

type CreatorDash = {
  days: number; revenueCents: number; shareCents: number; revenueTrend: number | null; purchases: number; purchasesTrend: number | null;
  openings: number; openingsTrend: number | null; averageBasketCents: number;
  audience: { buyers: number; newBuyers: number; repeatRate: number; completions: number };
  dailyRevenue: DayPoint[]; dailyPurchases: DayPoint[]; bestSellers: { name: string; purchases: number; revenueCents: number }[];
};

/** Sales of the last 30 days against the 30 before, the daily curve, best sellers and audience. */
function CreatorDashboard() {
  const t = useT();
  const [d, setD] = useState<CreatorDash | null>(null);
  useEffect(() => { api<CreatorDash>("/api/creator/dashboard").then(setD).catch(() => {}); }, []);
  if (!d) return <p className="section note">{t("Loading…")}</p>;
  const a = d.audience;
  return (
    <section className="section">
      <h2>{t("Sales dashboard")}</h2>
      <p className="sub">{t("Last {n} days, compared with the {n} days before.", { n: d.days })}</p>
      <div className="kpis">
        <div className="kpi"><b>{eur(d.revenueCents)}</b><span>{t("revenue")}</span><Trend value={d.revenueTrend} /></div>
        <div className="kpi"><b>{eur(d.shareCents)}</b><span>{t("your share (indicative)")}</span></div>
        <div className="kpi"><b>{d.purchases}</b><span>{t("purchases")}</span><Trend value={d.purchasesTrend} /></div>
        <div className="kpi"><b>{d.openings}</b><span>{t("openings")}</span><Trend value={d.openingsTrend} /></div>
        <div className="kpi"><b>{eur(d.averageBasketCents)}</b><span>{t("average basket")}</span></div>
        <div className="kpi"><b>{a.buyers}</b><span>{t("buyers · {n} new", { n: a.newBuyers })}</span></div>
        <div className="kpi"><b>{pct(a.repeatRate, 0)}</b><span>{t("buy more than once")}</span></div>
        <div className="kpi"><b>{a.completions}</b><span>{t("completed collections")}</span></div>
      </div>
      <div className="dash-grid">
        <DayBars title={t("Revenue per day")} data={d.dailyRevenue} format={eur} />
        <DayBars title={t("Purchases per day")} data={d.dailyPurchases} format={(v) => String(v)} />
      </div>
      <h3>{t("Best sellers")}</h3>
      {d.bestSellers.length === 0 ? <p className="note">{t("No sale in this period yet.")}</p> : (
        <ul className="dash-list">
          {d.bestSellers.map((b) => <li key={b.name}><span>{b.name}</span><b>{eur(b.revenueCents)} · {t.plural(b.purchases, { one: "{n} purchase", other: "{n} purchases" })}</b></li>)}
        </ul>
      )}
    </section>
  );
}
