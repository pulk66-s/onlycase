"use client";
/* eslint-disable @next/next/no-img-element -- media are served by /api/photos as-is, next/image adds nothing here */

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useMemo, useState, type ReactNode } from "react";
import { api, decraftCopies, PITY_DISABLED, tierOf, type CaseData, type Collection, type HistoryItem, type MarketCase, type MyCollection, type Photo, type RecoCase, type RecoReason, type TierRef } from "../types";
import { eur, pct } from "../lab/shared";
import { Icon } from "./icons";
import { cabOf, fileOf, MenuBar, Progress, quickOpen, Status, Tabs, useOs, variantOf, who, Window, type MenuItem, type Win } from "./wm";
import { spareRegular } from "@/lib/draw/foil";
import { creditedOr } from "@/lib/draw/duplicates";

type Common = {
  win: Win; active: boolean; onFocus: () => void; onClose: () => void; onMin: () => void; onMax: () => void;
  onMove: (x: number, y: number) => void; onSize: (w: number, h: number) => void;
};

/** The Help menu: the legal pages, one click away from every window. */
function useHelp(): MenuItem[] {
  const router = useRouter();
  return [
    { label: "Jeu responsable et probabilités", act: () => router.push("/legal/jeu-responsable") },
    { label: "Conditions de vente", act: () => router.push("/legal/cgv") },
  ];
}
const pct2 = (x: number) => `${(x * 100).toLocaleString("fr-FR", { maximumFractionDigits: 2 })} %`;

/* ---------- Explorer frame ---------- */

function Explorer({ menus, tools, address, side, status, children }: { menus: { label: string; items: MenuItem[] }[]; tools: ReactNode; address: ReactNode; side: ReactNode; status: ReactNode[]; children: ReactNode }) {
  return (
    <div className="w98-explorer">
      <MenuBar menus={menus} />
      <div className="w98-toolbar">{tools}</div>
      <div className="w98-address"><span>Adresse</span>{address}</div>
      <div className="w98-pane">
        <aside className="w98-webview">{side}</aside>
        <div className="w98-list">{children}</div>
      </div>
      <Status cells={status} />
    </div>
  );
}

function Tool({ icon, label, onClick, disabled, pressed }: { icon: Parameters<typeof Icon>[0]["name"]; label: string; onClick: () => void; disabled?: boolean; pressed?: boolean }) {
  return (
    <button type="button" className={`w98-tool${pressed ? " is-down" : ""}`} onClick={onClick} disabled={disabled} aria-pressed={pressed}>
      <Icon name={icon} size={24} /><span>{label}</span>
    </button>
  );
}

/** The web-view pane on the left of a folder, its title underlined by the era's colour rule. */
function WebHead({ title, icon }: { title: string; icon: Parameters<typeof Icon>[0]["name"] }) {
  return (
    <header className="w98-wv-head">
      <Icon name={icon} size={32} />
      <h3>{title}</h3>
      <i aria-hidden="true" />
    </header>
  );
}

/* ---------- C:\Caisses ---------- */

type View = "thumbs" | "icons" | "details";
type SortKey = "name" | "creator" | "photos" | "price";
const REASON: Record<RecoReason["kind"], (r: RecoReason) => string> = {
  continue: (r) => (r.kind === "continue" ? `Série en cours : ${r.owned}/${r.total}` : ""),
  creator: () => "D'un créateur que vous suivez",
  trending: () => "Beaucoup ouverte en ce moment",
  new: () => "Nouvelle",
};

export function Cases() {
  const os = useOs();
  const HELP = useHelp();
  const [cases, setCases] = useState<MarketCase[] | null>(null);
  const [reco, setReco] = useState<RecoCase[]>([]);
  const [view, setView] = useState<View>("thumbs");
  const [sort, setSort] = useState<{ key: SortKey; dir: 1 | -1 }>({ key: "name", dir: 1 });
  const [creator, setCreator] = useState("");
  const [sel, setSel] = useState<string | null>(null);

  useEffect(() => {
    api<{ cases: MarketCase[] }>("/api/cases").then((r) => setCases(r.cases)).catch(() => setCases([]));
    api<{ recommendations: RecoCase[] }>("/api/cases/recommended").then((r) => setReco(r.recommendations)).catch(() => {});
  }, []);

  const creators = useMemo(() => [...new Map((cases ?? []).map((c) => [c.creator.handle, who(c.creator.displayName)])).entries()], [cases]);
  const list = useMemo(() => {
    const val = (c: MarketCase): string | number => sort.key === "name" ? cabOf(c.series.title, c.name).toLowerCase() : sort.key === "creator" ? who(c.creator.displayName).toLowerCase() : sort.key === "photos" ? c.series.photoCount : c.priceCents;
    return (cases ?? []).filter((c) => !creator || c.creator.handle === creator).sort((a, b) => (val(a) < val(b) ? -sort.dir : val(a) > val(b) ? sort.dir : 0));
  }, [cases, creator, sort]);
  const picked = list.find((c) => c.slug === sel) ?? null;
  const reason = new Map(reco.map((r) => [r.slug, r.reason]));
  const props = (slug: string) => os.open({ k: "case", slug });
  const act = (c: MarketCase) => (quickOpen() ? props(c.slug) : setSel(c.slug));
  const sortBy = (key: SortKey) => setSort((s) => ({ key, dir: s.key === key ? (s.dir === 1 ? -1 : 1) : 1 }));

  return (
    <Explorer
      menus={[
        { label: "Fichier", items: [{ label: "Ouvrir", act: () => picked && props(picked.slug), disabled: !picked }, { label: "Propriétés", act: () => picked && props(picked.slug), disabled: !picked }] },
        { label: "Affichage", items: [
          { label: "Miniatures", act: () => setView("thumbs"), checked: view === "thumbs" },
          { label: "Grandes icônes", act: () => setView("icons"), checked: view === "icons" },
          { label: "Détails", act: () => setView("details"), checked: view === "details" },
          "sep",
          { label: "Trier par nom", act: () => setSort({ key: "name", dir: 1 }), checked: sort.key === "name" },
          { label: "Trier par créateur", act: () => setSort({ key: "creator", dir: 1 }), checked: sort.key === "creator" },
          { label: "Trier par prix", act: () => setSort({ key: "price", dir: 1 }), checked: sort.key === "price" },
        ] },
        { label: "Aide", items: HELP },
      ]}
      tools={<>
        <Tool icon="folder" label="Dossier parent" onClick={() => setCreator("")} disabled={!creator} />
        <span className="w98-tool-sep" aria-hidden="true" />
        <Tool icon="image" label="Miniatures" onClick={() => setView("thumbs")} pressed={view === "thumbs"} />
        <Tool icon="box" label="Icônes" onClick={() => setView("icons")} pressed={view === "icons"} />
        <Tool icon="doc" label="Détails" onClick={() => setView("details")} pressed={view === "details"} />
        <span className="w98-tool-sep" aria-hidden="true" />
        <Tool icon="info" label="Propriétés" onClick={() => picked && props(picked.slug)} disabled={!picked} />
      </>}
      address={
        <select className="w98-field" value={creator} onChange={(e) => { setCreator(e.target.value); setSel(null); }} aria-label="Adresse">
          <option value="">C:\Caisses</option>
          {creators.map(([h, n]) => <option key={h} value={h}>C:\Caisses\{n}</option>)}
        </select>
      }
      side={<>
        <WebHead title={creator ? creators.find(([h]) => h === creator)?.[1] ?? "Caisses" : "Caisses"} icon="box" />
        {picked ? (
          <div className="w98-wv-item">
            <div className="w98-wv-thumb">{picked.series.coverUrl ? <img src={picked.series.coverUrl} alt="" /> : <Icon name="box" size={64} />}</div>
            <p><b>{cabOf(picked.series.title, picked.name)}</b></p>
            <p>Caisse OnlyCase</p>
            <p>Créateur : {who(picked.creator.displayName)}</p>
            <p>Contenu : {picked.series.photoCount} photos</p>
            <p>Prix : {eur(picked.priceCents)}, les 10 : {eur(picked.bundlePriceCents)}</p>
            {reason.get(picked.slug) && <p className="w98-wv-note">{REASON[reason.get(picked.slug)!.kind](reason.get(picked.slug)!)}</p>}
            <button type="button" className="w98-link" onClick={() => props(picked.slug)}>Propriétés</button>
          </div>
        ) : (
          <div className="w98-wv-item">
            <p>Sélectionnez une caisse pour voir sa description.</p>
            {reco.length > 0 && <>
              <p className="w98-wv-sub">Suggestions</p>
              <ul className="w98-wv-links">
                {reco.slice(0, 5).map((r) => (
                  <li key={r.slug}><button type="button" className="w98-link" onClick={() => props(r.slug)}>{cabOf(r.series.title, r.name)}</button><small>{REASON[r.reason.kind](r.reason)}</small></li>
                ))}
              </ul>
            </>}
          </div>
        )}
      </>}
      status={[`${list.length} objet(s)${picked ? ", 1 sélectionné" : ""}`, picked ? eur(picked.priceCents) : "", "Poste de travail"]}
    >
      {!cases ? <p className="w98-wait">Lecture de C:\Caisses…</p> : view === "details" ? (
        <table className="w98-details">
          <thead><tr>
            {([["name", "Nom"], ["creator", "Créateur"], ["photos", "Photos"], ["price", "Prix"]] as [SortKey, string][]).map(([k, l]) => (
              <th key={k} scope="col" aria-sort={sort.key === k ? (sort.dir === 1 ? "ascending" : "descending") : undefined}>
                <button type="button" onClick={() => sortBy(k)}>{l}{sort.key === k && <i className={sort.dir === 1 ? "up" : "down"} aria-hidden="true" />}</button>
              </th>
            ))}
            <th scope="col"><span>Les 10</span></th>
          </tr></thead>
          <tbody>
            {list.map((c) => (
              <tr key={c.slug} className={sel === c.slug ? "is-sel" : ""} onClick={() => act(c)} onDoubleClick={() => props(c.slug)}>
                <td><button type="button" className="w98-rowbtn" onKeyDown={(e) => { if (e.key === "Enter") { e.preventDefault(); props(c.slug); } }} onFocus={() => setSel(c.slug)}><Icon name="box" size={16} />{cabOf(c.series.title, c.name)}</button></td>
                <td>{who(c.creator.displayName)}</td>
                <td className="num">{c.series.photoCount}</td>
                <td className="num">{eur(c.priceCents)}</td>
                <td className="num">{eur(c.bundlePriceCents)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      ) : (
        <ul className={`w98-items is-${view}`}>
          {list.map((c) => (
            <li key={c.slug}>
              <button type="button" className={`w98-item${sel === c.slug ? " is-sel" : ""}`} onClick={() => act(c)} onDoubleClick={() => props(c.slug)}
                onKeyDown={(e) => { if (e.key === "Enter") { e.preventDefault(); props(c.slug); } }} title={c.name}>
                {view === "thumbs"
                  ? <span className="w98-thumb">{c.series.coverUrl ? <img src={c.series.coverUrl} alt="" loading="lazy" draggable={false} /> : <Icon name="box" size={48} />}</span>
                  : <Icon name="box" size={32} />}
                <span className="w98-label">{cabOf(c.series.title, c.name)}</span>
              </button>
            </li>
          ))}
        </ul>
      )}
    </Explorer>
  );
}

/* ---------- Properties of a case ---------- */

type PropTab = "gen" | "odds" | "pity" | "content";

export function CaseProps({ slug, common }: { slug: string; common: Common }) {
  const os = useOs();
  const [d, setD] = useState<CaseData | null>(null);
  const [col, setCol] = useState<Collection | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [tab, setTab] = useState<PropTab>("gen");

  useEffect(() => { api<CaseData>(`/api/cases/${slug}`).then(setD).catch((e: Error) => setErr(e.message)); }, [slug, os.version]);
  useEffect(() => { if (d) api<Collection>(`/api/series/${d.series.slug}/collection`).then(setCol).catch(() => setCol(null)); }, [d]);

  const title = d ? `Propriétés de ${cabOf(d.series.title, d.case.name)}` : "Propriétés";
  const excluded = !!os.me.selfExcludedUntil && new Date(os.me.selfExcludedUntil) > new Date();
  const blocked = !d?.case.active || excluded;
  const discount = d ? Math.round((1 - d.case.bundlePriceCents / (d.case.priceCents * 10)) * 100) : 0;
  const go = (quantity: 1 | 10) => d && os.install({
    kind: "open", slug: d.case.slug, quantity, seriesSlug: d.series.slug, seriesTitle: d.series.title, caseName: d.case.name,
    cost: eur(quantity === 1 ? d.case.priceCents : d.case.bundlePriceCents),
  });

  return (
    <Window {...common} title={title} icon="box" resizable={false} noMax>
      <div className="w98-props">
        {err ? <p className="w98-err">{err}</p> : !d ? <p className="w98-wait">Lecture des propriétés…</p> : <>
          <Tabs<PropTab> value={tab} onChange={setTab} tabs={[{ id: "gen", label: "Général" }, { id: "odds", label: "Probabilités" }, { id: "pity", label: "Compteurs" }, { id: "content", label: "Contenu" }]} />
          <div className="w98-tabpanel" role="tabpanel">
            {tab === "gen" && <>
              <div className="w98-prop-head">
                <div className="w98-prop-cover">{d.series.coverUrl ? <img src={d.series.coverUrl} alt={d.series.title} /> : <Icon name="box" size={48} />}</div>
                <input className="w98-field" value={cabOf(d.series.title, d.case.name)} readOnly aria-label="Nom" />
              </div>
              <hr />
              <dl className="w98-dl">
                <dt>Type :</dt><dd>Caisse OnlyCase ({variantOf(d.case.name)})</dd>
                <dt>Emplacement :</dt><dd>C:\Caisses\{who(d.creator.displayName)}</dd>
                <dt>Contenu :</dt><dd>{d.series.photoCount} photos, série « {d.series.title} »</dd>
                {d.collection && <><dt>Possédées :</dt><dd>{d.collection.owned} sur {d.collection.total}{d.collection.completedAt ? ", série complète" : ""}</dd></>}
              </dl>
              {d.series.description && <p className="w98-prop-desc">{d.series.description}</p>}
              <hr />
              <fieldset className="w98-group">
                <legend>Installation</legend>
                <div className="w98-install">
                  <button type="button" className="w98-btn is-default" disabled={blocked} onClick={() => go(1)}>Installer 1 photo<small>{eur(d.case.priceCents)}</small></button>
                  <button type="button" className="w98-btn" disabled={blocked} onClick={() => go(10)}>Installer 10 photos<small>{eur(d.case.bundlePriceCents)}{discount > 0 ? `, -${discount} %` : ""}</small></button>
                </div>
                {excluded && <p className="w98-err">Pause active jusqu&apos;au {new Date(os.me.selfExcludedUntil!).toLocaleDateString("fr-FR")}.</p>}
                {!d.case.active && <p className="w98-err">Cette caisse n&apos;est plus disponible.</p>}
                <p className="w98-fine">
                  Tirage aléatoire, sans valeur monétaire, réservé aux 18+. Le contenu est livré dès l&apos;ouverture, sans droit de rétractation
                  (<Link href="/legal/cgv">CGV</Link>, <Link href="/legal/jeu-responsable">probabilités</Link>). Paiement simulé en local.
                </p>
              </fieldset>
            </>}
            {tab === "odds" && <>
              <table className="w98-details is-static">
                <thead><tr><th scope="col"><span>Rareté</span></th><th scope="col"><span>Photos</span></th><th scope="col"><span>Taux</span></th><th scope="col"><span>Avec garantie</span></th></tr></thead>
                <tbody>
                  {d.rarities.map((r) => (
                    <tr key={r.key}>
                      <td><i className="w98-swatch" style={{ background: r.color }} />{r.label}</td>
                      <td className="num">{r.photoCount}</td><td className="num">{pct(r.baseRate)}</td><td className="num">{pct(r.consolidatedRate)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
              <p className="w98-fine">« Avec garantie » tient compte des compteurs. <Link href="/legal/jeu-responsable">Détail des probabilités</Link></p>
            </>}
            {tab === "pity" && <Pity d={d} />}
            {tab === "content" && (col
              ? <PhotoGrid photos={col.photos} tiers={col.tiers} series={d.series.title} previews={d.previews} small />
              : <p className="w98-wait">Lecture du contenu…</p>)}
          </div>
          <div className="w98-dlg-btns">
            <button type="button" className="w98-btn is-default" onClick={common.onClose}>OK</button>
            <button type="button" className="w98-btn" onClick={common.onClose}>Annuler</button>
            <button type="button" className="w98-btn" disabled>Appliquer</button>
          </div>
        </>}
      </div>
    </Window>
  );
}

function Pity({ d }: { d: CaseData }) {
  const me = d.me;
  const rows = me ? [
    { label: d.guaranteeTier.label, color: d.guaranteeTier.color, every: d.pity.rareEvery, left: me.rareGuaranteedIn },
    { label: d.topTier.label, color: d.topTier.color, every: d.pity.hard, left: me.legendaryGuaranteedIn },
  ].filter((r) => r.every < PITY_DISABLED) : [];
  if (!rows.length) return <p className="w98-wait">Aucune garantie sur cette caisse.</p>;
  return (
    <div className="w98-pity">
      {rows.map((r) => (
        <fieldset key={r.label} className="w98-group">
          <legend><i className="w98-swatch" style={{ background: r.color }} />{r.label}</legend>
          <p>Garantie dans <b>{r.left}</b> ouverture{r.left > 1 ? "s" : ""} au plus.</p>
          <Progress value={(r.every - r.left) / r.every} label={`${r.label} : ${r.every - r.left} sur ${r.every}`} />
          <p className="w98-fine">{r.every - r.left} sur {r.every}</p>
        </fieldset>
      ))}
      {me && <p className="w98-fine">Prochaine ouverture : {pct2(me.nextLegendaryChance)} de chances de {d.topTier.label}{me.softPityActive ? ", chances en hausse" : ""}.</p>}
    </div>
  );
}

/* ---------- Photos as files ---------- */

function PhotoGrid({ photos, tiers, series, previews = [], small = false, onPick, sel }: {
  photos: Photo[]; tiers: TierRef[]; series: string; previews?: CaseData["previews"]; small?: boolean; onPick?: (p: Photo | null) => void; sel?: string | null;
}) {
  const os = useOs();
  const teaser = new Map(previews.map((p) => [p.id, p.previewUrl]));
  const show = (p: Photo) => {
    if (!p.imageUrl || p.removed || p.quantity < 1) return;
    const t = tierOf(tiers, p.rarity);
    os.view({ file: fileOf(p.number, p.title, p.kind), title: p.title, url: p.imageUrl, kind: p.kind, number: p.number, series, tier: t, note: p.quantity > 1 ? `${p.quantity} exemplaires` : "1 exemplaire" });
  };
  return (
    <ul className={`w98-items is-thumbs${small ? " is-small" : ""}`}>
      {photos.map((p) => {
        const owned = p.quantity > 0 && !p.removed;
        const t = tierOf(tiers, p.rarity);
        const blur = !owned ? teaser.get(p.id) : undefined;
        const name = owned ? fileOf(p.number, p.title, p.kind) : `${String(p.number).padStart(2, "0")}_????.jpg`;
        return (
          <li key={p.id}>
            <button type="button" className={`w98-item${owned ? "" : " is-missing"}${sel === p.id ? " is-sel" : ""}`}
              onClick={() => { if (quickOpen() || !onPick) show(p); else onPick(p); }}
              onDoubleClick={() => show(p)}
              onKeyDown={(e) => { if (e.key === "Enter") { e.preventDefault(); show(p); } }}
              title={owned ? p.title : p.removed ? "Fichier supprimé par la modération" : "Fichier introuvable"}>
              <span className="w98-thumb" style={{ "--tc": t.color } as React.CSSProperties}>
                {owned && (p.thumbUrl || p.kind === "image")
                  ? <img src={p.thumbUrl ?? p.imageUrl!} alt="" loading="lazy" draggable={false} />
                  : blur ? <img className="is-teaser" src={blur} alt="" loading="lazy" draggable={false} /> : <Icon name={owned ? "image" : "missing"} size={small ? 32 : 48} />}
                {p.quantity > 1 && <b className="w98-badge">×{p.quantity}</b>}
                {p.isBonus && <b className="w98-badge is-bonus">bonus</b>}
                <i className="w98-tier" title={t.label} />
              </span>
              <span className="w98-label">{name}</span>
            </button>
          </li>
        );
      })}
    </ul>
  );
}

/* ---------- C:\Collection ---------- */

export function Coll({ slug, common }: { slug: string | null; common: Common }) {
  const os = useOs();
  const HELP = useHelp();
  const [list, setList] = useState<MyCollection[] | null>(null);
  const [col, setCol] = useState<Collection | null>(null);
  const [sel, setSel] = useState<Photo | null>(null);
  const [selFolder, setSelFolder] = useState<string | null>(null);

  useEffect(() => { api<{ collections: MyCollection[] }>("/api/me/collections").then((r) => setList(r.collections)).catch(() => setList([])); }, [os.version]);
  useEffect(() => {
    if (!slug) return;
    api<Collection>(`/api/series/${slug}/collection`).then((c) => { setCol(c); setSel(null); }).catch(() => setCol(null));
  }, [slug, os.version]);

  const here = slug && col?.series.slug === slug ? col : null;
  const path = slug ? `C:\\Collection\\${here?.series.title ?? list?.find((c) => c.slug === slug)?.title ?? slug}` : "C:\\Collection";
  const enter = (s: string) => os.open({ k: "coll", slug: s });
  const pickedFolder = list?.find((c) => c.slug === selFolder) ?? null;
  const fileName = (p: Photo) => (p.quantity > 0 && !p.removed ? fileOf(p.number, p.title, p.kind) : `${String(p.number).padStart(2, "0")}_????.jpg`);

  return (
    <Window {...common} title={path} icon="folder">
      <Explorer
        menus={[
          { label: "Fichier", items: [{ label: "Fermer", act: common.onClose }] },
          { label: "Aller à", items: [{ label: "Dossier parent", act: () => os.open({ k: "coll", slug: null }), disabled: !slug }, { label: "Caisses", act: () => os.open({ k: "cases" }) }] },
          { label: "Aide", items: HELP },
        ]}
        tools={<>
          <Tool icon="folder" label="Dossier parent" onClick={() => os.open({ k: "coll", slug: null })} disabled={!slug} />
          <Tool icon="box" label="Caisses" onClick={() => os.open({ k: "cases" })} />
        </>}
        address={
          <select className="w98-field" value={slug ?? ""} onChange={(e) => os.open({ k: "coll", slug: e.target.value || null })} aria-label="Adresse">
            <option value="">C:\Collection</option>
            {(list ?? []).map((c) => <option key={c.slug} value={c.slug}>C:\Collection\{c.title}</option>)}
          </select>
        }
        side={slug ? (
          here ? <>
            <WebHead title={here.series.title} icon="folder" />
            <div className="w98-wv-item">
              <p>{here.owned} fichiers sur {here.total}{here.completedAt ? ", collection complète" : ""}</p>
              <Progress value={here.owned / Math.max(1, here.total)} label="Avancement" />
              <p>Éclats : <b>{here.shardBalance}</b></p>
              {sel ? (
                <div className="w98-wv-file">
                  <p><b>{fileName(sel)}</b></p>
                  {sel.quantity > 0 && !sel.removed ? <>
                    <p><i className="w98-swatch" style={{ background: tierOf(here.tiers, sel.rarity).color }} />{tierOf(here.tiers, sel.rarity).label}</p>
                    <p>{sel.quantity} exemplaire{sel.quantity > 1 ? "s" : ""}{sel.isBonus ? ", bonus" : ""}</p>
                  </> : <p className="w98-err">{sel.removed ? "Fichier supprimé par la modération." : "Fichier introuvable."}</p>}
                </div>
              ) : null}
              {here.craftCases.length > 0 && <>
                <p className="w98-wv-sub">Restaurer avec les éclats</p>
                {here.craftCases.map((k) => (
                  <button key={k.slug} type="button" className="w98-btn is-wide" disabled={here.shardBalance < k.cost}
                    onClick={() => os.install({ kind: "craft", slug: k.slug, quantity: 1, seriesSlug: here.series.slug, seriesTitle: here.series.title, caseName: k.name, cost: `${k.cost} éclats` })}>
                    {variantOf(k.name)}<small>{k.cost} éclats</small>
                  </button>
                ))}
              </>}
            </div>
          </> : <WebHead title="Collection" icon="folder" />
        ) : <>
          <WebHead title="Ma collection" icon="folder" />
          <div className="w98-wv-item">
            {pickedFolder ? <>
              <p><b>{pickedFolder.title}</b></p>
              <p>Dossier de fichiers</p>
              <p>De {who(pickedFolder.creator.displayName)}</p>
              <p>{pickedFolder.owned} sur {pickedFolder.total} fichiers</p>
              <Progress value={pickedFolder.owned / Math.max(1, pickedFolder.total)} label="Avancement" />
            </> : <p>Une série par dossier.</p>}
          </div>
        </>}
        status={slug && here
          ? [`${here.photos.length} objet(s)`, `${here.owned} présents, ${here.total - here.owned} introuvables`, "Poste de travail"]
          : [`${list?.length ?? 0} objet(s)`, "", "Poste de travail"]}
      >
        {slug ? (
          here ? <PhotoGrid photos={here.photos} tiers={here.tiers} series={here.series.title} onPick={setSel} sel={sel?.id} /> : <p className="w98-wait">Lecture du dossier…</p>
        ) : !list ? <p className="w98-wait">Lecture de C:\Collection…</p> : list.length === 0 ? (
          <div className="w98-empty">
            <p>Ce dossier est vide.</p>
            <button type="button" className="w98-btn" onClick={() => os.open({ k: "cases" })}>Ouvrir C:\Caisses</button>
          </div>
        ) : (
          <ul className="w98-items is-icons">
            {list.map((c) => (
              <li key={c.slug}>
                <button type="button" className={`w98-item${selFolder === c.slug ? " is-sel" : ""}`}
                  onClick={() => (quickOpen() ? enter(c.slug) : setSelFolder(c.slug))} onDoubleClick={() => enter(c.slug)}
                  onKeyDown={(e) => { if (e.key === "Enter") { e.preventDefault(); enter(c.slug); } }}>
                  <span className="w98-folder">
                    <Icon name="folder" size={32} />
                    {c.owned >= c.total && <Icon name="star" size={16} className="w98-folder-star" />}
                  </span>
                  <span className="w98-label">{c.title}<small>{c.owned}/{c.total}</small></span>
                </button>
              </li>
            ))}
          </ul>
        )}
      </Explorer>
    </Window>
  );
}

/* ---------- Carnet.txt ---------- */

type Line = HistoryItem & { caseName: string };
const pad = (s: string, n: number) => (s.length > n ? `${s.slice(0, n - 1)}…` : s.padEnd(n));
const stamp = new Intl.DateTimeFormat("fr-FR", { day: "2-digit", month: "2-digit", year: "2-digit", hour: "2-digit", minute: "2-digit" });

export function Notes() {
  const os = useOs();
  const HELP = useHelp();
  const [rows, setRows] = useState<Line[] | null>(null);
  const [wrap, setWrap] = useState(false);
  useEffect(() => { api<{ openings: Line[] }>("/api/me/history").then((r) => setRows(r.openings)).catch(() => setRows([])); }, [os.version]);
  const s = os.me.stats;
  const text = rows === null ? "Ouverture de Carnet.txt…" : [
    `CARNET.TXT  journal des installations de @${os.me.username}`,
    `${s.openings} photos installées, ${s.distinctPhotos} différentes, ${s.completedSeries} série(s) complète(s), ${s.shards} éclats.`,
    "",
    `${pad("Date", 15)} ${pad("N°", 6)} ${pad("Caisse", 34)} ${pad("Photo", 30)} ${pad("Rareté", 16)} Note`,
    "-".repeat(118),
    ...rows.map((r) => `${pad(stamp.format(new Date(r.at)).replace(",", ""), 15)} ${pad(`#${String(r.nonce).padStart(4, "0")}`, 6)} ${pad(r.caseName.replace(/\s+—\s+/, " / "), 34)} ${pad(`${String(r.photo.number).padStart(2, "0")} ${r.photo.title}`, 30)} ${pad(r.rarity.label, 16)} ${r.isNew ? "nouvelle" : creditedOr(r, (n) => `doublon +${n}`, "doublon")}${r.bundle > 1 ? "  (lot de 10)" : ""}`),
    ...(rows.length ? [] : ["(rien d'installé pour l'instant)"]),
  ].join("\n");
  return (
    <div className="w98-notepad">
      <MenuBar menus={[
        { label: "Fichier", items: [{ label: "Enregistrer", disabled: true }, "sep", { label: "Quitter", act: () => os.close("notes") }] },
        { label: "Format", items: [{ label: "Retour automatique à la ligne", act: () => setWrap((w) => !w), checked: wrap }] },
        { label: "Aide", items: HELP },
      ]} />
      <textarea className={`w98-paper${wrap ? " is-wrap" : ""}`} value={text} readOnly spellCheck={false} aria-label="Carnet" wrap={wrap ? "soft" : "off"} />
    </div>
  );
}

/* ---------- Lisez-moi.txt ---------- */

export function Readme() {
  const HELP = useHelp();
  return (
    <div className="w98-notepad">
      <MenuBar menus={[{ label: "Fichier", items: [{ label: "Enregistrer", disabled: true }] }, { label: "Aide", items: HELP }]} />
      <div className="w98-paper is-wrap is-doc">
        <p>LISEZ-MOI.TXT</p>
        <p>OnlyCase 98, bêta fermée.</p>
        <p>Chaque caisse (.cab) contient une série de photos publiées par un créateur. L&apos;installer copie une photo tirée au hasard dans C:\Collection. Les doublons partent dans la Corbeille : la vider les transforme en éclats, et les éclats restaurent un fichier manquant.</p>
        <p>Réservé aux personnes majeures (18+). Tirage aléatoire, sans valeur monétaire, sans revente possible.</p>
        <p>Probabilités et jeu responsable : <Link href="/legal/jeu-responsable">/legal/jeu-responsable</Link><br />Conditions de vente : <Link href="/legal/cgv">/legal/cgv</Link><br />Besoin d&apos;aide : Joueurs Info Service, 09 74 75 13 13 (appel non surtaxé).</p>
        <p>Revenir à l&apos;app actuelle : <Link href="/">onlycase</Link></p>
      </div>
    </div>
  );
}

/* ---------- Corbeille: spare copies, turned into shards when emptied ---------- */

type Spare = { photo: Photo; series: string; spare: number; shards: number; tier: TierRef };

export function Trash() {
  const os = useOs();
  const HELP = useHelp();
  const [spares, setSpares] = useState<Spare[] | null>(null);
  const [busy, setBusy] = useState(false);
  const [sel, setSel] = useState<string | null>(null);

  useEffect(() => {
    api<{ collections: MyCollection[] }>("/api/me/collections")
      .then((r) => Promise.all(r.collections.map((c) => api<Collection>(`/api/series/${c.slug}/collection`).catch(() => null))))
      .then((cols) => setSpares(cols.flatMap((c) => !c ? [] : c.photos.filter((p) => spareRegular(p.quantity, p.foils) > 0 && !p.removed).map((p) => {
        const t = c.tiers.find((x) => x.key === p.rarity);
        const spare = spareRegular(p.quantity, p.foils); // foils never go
        return { photo: p, series: c.series.title, spare, shards: (t?.shards ?? 0) * spare, tier: t ?? tierOf(c.tiers, p.rarity) };
      }))))
      .catch(() => setSpares([]));
  }, [os.version]);

  const total = (spares ?? []).reduce((n, s) => n + s.spare, 0);
  const worth = (spares ?? []).reduce((n, s) => n + s.shards, 0);

  const empty = (only?: Spare) => {
    const items = only ? [only] : spares ?? [];
    const n = items.reduce((a, s) => a + s.spare, 0), w = items.reduce((a, s) => a + s.shards, 0);
    os.alert({
      title: "Confirmer la suppression", icon: "warn",
      text: <p>Transformer {n} doublon{n > 1 ? "s" : ""} en {w} éclats ? Un exemplaire de chaque photo reste toujours dans votre collection.</p>,
      buttons: [
        { label: "Oui", act: async () => {
          setBusy(true);
          try {
            const r = await decraftCopies(items.flatMap((s) => Array.from({ length: s.spare }, () => s.photo.id)));
            os.bump(); os.reloadMe(); setSel(null);
            os.alert({ title: "Corbeille", icon: "info", text: <p>{r.gained} éclats récupérés.</p>, buttons: [{ label: "OK" }] });
          } catch (e) {
            if ((e as { partial?: unknown }).partial) { os.bump(); os.reloadMe(); } // the requests before the failure went through
            os.alert({ title: "Erreur", icon: "warn", text: <p>{(e as Error).message}</p>, buttons: [{ label: "OK" }] });
          } finally { setBusy(false); }
        } },
        { label: "Non" },
      ],
    });
  };
  const picked = spares?.find((s) => s.photo.id === sel);

  return (
    <div className="w98-explorer">
      <MenuBar menus={[
        { label: "Fichier", items: [{ label: "Vider la Corbeille", act: () => empty(), disabled: !total || busy }, { label: "Recycler la sélection", act: () => picked && empty(picked), disabled: !picked || busy }] },
        { label: "Aide", items: HELP },
      ]} />
      <div className="w98-toolbar">
        <Tool icon="trash" label="Vider la Corbeille" onClick={() => empty()} disabled={!total || busy} />
        <Tool icon="star" label="Recycler" onClick={() => picked && empty(picked)} disabled={!picked || busy} />
      </div>
      <div className="w98-list is-flat">
        {!spares ? <p className="w98-wait">Lecture de la Corbeille…</p> : spares.length === 0 ? <div className="w98-empty"><Icon name="trash" size={48} /><p>La Corbeille est vide.</p></div> : (
          <table className="w98-details">
            <thead><tr><th scope="col"><span>Nom</span></th><th scope="col"><span>Emplacement d&apos;origine</span></th><th scope="col"><span>Rareté</span></th><th scope="col"><span>En trop</span></th><th scope="col"><span>Éclats</span></th></tr></thead>
            <tbody>
              {spares.map((s) => (
                <tr key={s.photo.id} className={sel === s.photo.id ? "is-sel" : ""} onClick={() => setSel(s.photo.id)}>
                  <td><button type="button" className="w98-rowbtn" onFocus={() => setSel(s.photo.id)}><Icon name="image" size={16} />{fileOf(s.photo.number, s.photo.title, s.photo.kind)}</button></td>
                  <td>C:\Collection\{s.series}</td>
                  <td><i className="w98-swatch" style={{ background: s.tier.color }} />{s.tier.label}</td>
                  <td className="num">{s.spare}</td>
                  <td className="num">{s.shards}</td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </div>
      <Status cells={[`${spares?.length ?? 0} objet(s)`, `${total} doublon${total > 1 ? "s" : ""}`, `${worth} éclats à récupérer`]} />
    </div>
  );
}

/* ---------- Poste de travail: the member's system properties ---------- */

export function Sys({ tab: initial, onClose }: { tab?: "gen" | "jeu"; onClose: () => void }) {
  const os = useOs();
  const [tab, setTab] = useState<"gen" | "jeu">(initial ?? "gen");
  const me = os.me, s = me.stats;
  const limit = me.weeklySpendLimitCents;
  const excluded = !!me.selfExcludedUntil && new Date(me.selfExcludedUntil) > new Date();
  return (
    <div className="w98-props">
      <Tabs value={tab} onChange={setTab} tabs={[{ id: "gen", label: "Général" }, { id: "jeu", label: "Jeu responsable" }]} />
      <div className="w98-tabpanel" role="tabpanel">
        {tab === "gen" ? (
          <div className="w98-sys">
            <div className="w98-sys-art" aria-hidden="true"><Icon name="computer" size={96} /></div>
            <dl className="w98-sys-dl">
              <dt>Système :</dt><dd>OnlyCase 98<br />Bêta fermée</dd>
              <dt>Enregistré au nom de :</dt><dd>@{me.username}<br />depuis {new Date(me.memberSince).toLocaleDateString("fr-FR", { month: "long", year: "numeric" })}</dd>
              <dt>Ordinateur :</dt>
              <dd>
                {s.openings} photos installées<br />
                {s.distinctPhotos} photos différentes<br />
                {s.completedSeries} série{s.completedSeries > 1 ? "s" : ""} complète{s.completedSeries > 1 ? "s" : ""}<br />
                {s.shards} éclats<br />
                {s.bestRarity ? <>Meilleure rareté : <i className="w98-swatch" style={{ background: s.bestRarity.color }} />{s.bestRarity.label}</> : "Aucune rareté"}
              </dd>
            </dl>
          </div>
        ) : (
          <div className="w98-jeu">
            <fieldset className="w98-group">
              <legend>Cette semaine</legend>
              <p>{eur(me.weeklySpentCents)} dépensés{limit != null ? ` sur ${eur(limit)}` : ", sans plafond"}.</p>
              {limit != null && <Progress value={me.weeklySpentCents / Math.max(1, limit)} label="Plafond de la semaine" />}
              {me.spendAlert === "HIGH_SPEND" && <p className="w98-warnline"><Icon name="warn" size={16} />Vous avez beaucoup dépensé ces 7 derniers jours. Un plafond peut aider.</p>}
              {me.spendAlert === "NEAR_LIMIT" && <p className="w98-warnline"><Icon name="warn" size={16} />Vous approchez de votre plafond.</p>}
              {me.spendAlert === "LIMIT_REACHED" && <p className="w98-warnline"><Icon name="warn" size={16} />Plafond atteint pour cette semaine.</p>}
            </fieldset>
            <fieldset className="w98-group">
              <legend>Pause</legend>
              <p>{excluded ? `Pause active jusqu'au ${new Date(me.selfExcludedUntil!).toLocaleDateString("fr-FR")}.` : "Aucune pause en cours."}</p>
              <Link className="w98-btn" href="/">Régler le plafond, faire une pause…</Link>
            </fieldset>
            <p className="w98-fine">Joueurs Info Service : 09 74 75 13 13. <Link href="/legal/jeu-responsable">Jeu responsable et probabilités</Link></p>
          </div>
        )}
      </div>
      <div className="w98-dlg-btns">
        <button type="button" className="w98-btn is-default" onClick={onClose}>OK</button>
        <button type="button" className="w98-btn" onClick={onClose}>Annuler</button>
      </div>
    </div>
  );
}
