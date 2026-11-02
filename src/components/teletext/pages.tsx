"use client";

import { useEffect, useState } from "react";
import { api, PITY_DISABLED, tierOf, type CaseData, type Collection, type HistoryItem, type Photo, type RecoCase } from "../types";
import { frameNo, Media, pct } from "../lab/shared";
import {
  band, casePage, clean, colPage, eur, fit, ink, L, leader, Masthead, Mosaic, onBand, rfit, s, tone, useTT, wrap,
  Body, type Fast, type Gfx, type Line, type Seg,
} from "./screen";

const blank = (n: number): Line[] => Array.from({ length: n }, () => null);
const at = (lines: Line[], r: number, l: Line) => { lines[r - 1] = l; };
const pctT = (x: number) => pct(x).replace(/\s/g, "");
const who = (p: { me: { username: string; stats: { shards: number } } | null }) =>
  p.me ? [s(` @${p.me.username}`, "c"), s(`  ${p.me.stats.shards} ÉCLATS`, "m")] : [];

/* ---------- 100: index ---------- */

const REASON: Record<RecoCase["reason"]["kind"], (r: RecoCase["reason"]) => string> = {
  continue: (r) => (r.kind === "continue" ? `${r.owned}/${r.total}` : ""),
  creator: () => "SUIVI",
  trending: () => "EN VUE",
  new: () => "NOUVEAU",
};

export function Index() {
  const ctl = useTT();
  const [reco, setReco] = useState<RecoCase[]>([]);
  useEffect(() => { api<{ recommendations: RecoCase[] }>("/api/cases/recommended").then((r) => setReco(r.recommendations)).catch(() => {}); }, []);
  const lines = blank(22);
  for (let r = 1; r <= 4; r++) at(lines, r, { s: [], bg: "b" });
  at(lines, 5, L(s(" PHOTOS À COLLECTIONNER", "c"), s("           18+ ", "w"), s(" ", "w", { bg: "r" })));
  at(lines, 7, leader("Tirages", 200));
  at(lines, 8, leader("Collection", 300));
  at(lines, 9, leader("Carnet", 400));
  at(lines, 10, leader("Mentions, jeu responsable", 888));
  at(lines, 12, { s: [s(" À LA UNE", "y")], bg: "r", dh: true });
  reco.slice(0, 7).forEach((c, i) => {
    const p = casePage(ctl.cases, c.slug);
    at(lines, 14 + i, L(s(` ${p} `, "y", { go: p }), s(fit(clean(c.series.title), 25), i % 2 ? "c" : "w", { go: p }), s(rfit(REASON[c.reason.kind](c.reason), 9), "g")));
  });
  const gfx: Gfx[] = [{ key: "mast", x: 0, y: 1, w: 40, h: 4, el: <Masthead word="ONLYCASE" w={40} h={4} /> }];
  return <Body lines={lines} gfx={gfx} status={who(ctl)} fast={[{ t: "Tirages", go: 200 }, { t: "Collect.", go: 300 }, { t: "Carnet", go: 400 }, { t: "Mentions", go: 888 }]} />;
}

/* ---------- 200: cases ---------- */

export function Cases() {
  const ctl = useTT();
  const per = 17;
  const subs = Math.max(1, Math.ceil(ctl.cases.length / per));
  const lines = blank(22);
  at(lines, 1, band("Tirages", "r", "y"));
  at(lines, 3, L(s(" PAGE TITRE                       PRIX", "c")));
  ctl.cases.slice((ctl.sub - 1) * per, ctl.sub * per).forEach((c, i) => {
    const p = 201 + (ctl.sub - 1) * per + i;
    at(lines, 4 + i, L(s(` ${p} `, "y", { go: p }), s(fit(clean(c.series.title), 25), i % 2 ? "c" : "w", { go: p }), s(rfit(eur(c.priceCents), 9), "g")));
  });
  if (!ctl.cases.length) at(lines, 5, L(s(" AUCUN TIRAGE OUVERT", "w")));
  return <Body lines={lines} subs={subs} rotate={12000} status={who(ctl)} fast={[{ t: "Index", go: 100 }, { t: "Collect.", go: 300 }, { t: "Carnet", go: 400 }, { t: "Mentions", go: 888 }]} />;
}

/* ---------- 201-299: one case, three rotating subpages ---------- */

export function CasePage({ slug }: { slug: string }) {
  const ctl = useTT();
  const [d, setD] = useState<CaseData | null>(null);
  const [err, setErr] = useState<string | null>(null);
  useEffect(() => { api<CaseData>(`/api/cases/${slug}`).then(setD).catch((e: Error) => setErr(e.message)); }, [slug, ctl.version]);

  const lines = blank(22);
  if (!d) {
    if (err) at(lines, 10, L(s(` ${clean(err)}`, "r")));
    return <Body lines={lines} />;
  }
  const excluded = ctl.me?.selfExcludedUntil ?? d.me?.selfExcludedUntil ?? null;
  const blocked = !d.case.active || !!excluded;
  const discount = Math.round((1 - d.case.bundlePriceCents / (d.case.priceCents * 10)) * 100);
  const job = (quantity: 1 | 10) => ctl.develop({ kind: "open", slug: d.case.slug, quantity, seriesSlug: d.series.slug, caseName: clean(d.case.name), from: casePage(ctl.cases, slug) });
  const pity = d.me ? [
    { label: d.guaranteeTier.label, color: d.guaranteeTier.color, every: d.pity.rareEvery, left: d.me.rareGuaranteedIn },
    { label: d.topTier.label, color: d.topTier.color, every: d.pity.hard, left: d.me.legendaryGuaranteedIn },
  ].filter((r) => r.every < PITY_DISABLED) : [];
  const previews = d.previews.slice(0, 3);
  const subs = pity.length || previews.length ? 3 : 2;
  const gfx: Gfx[] = [];

  at(lines, 1, band(fit(clean(d.series.title), 37), "b", "y"));
  at(lines, 3, L(s(" par ", "w"), s(fit(clean(d.creator.displayName), 22), "c"), s(rfit(`${d.series.photoCount} PHOTOS`, 12), "g")));

  if (ctl.sub === 1) {
    gfx.push({ key: "cover", x: 1, y: 5, w: 20, h: 14, el: <Mosaic src={d.series.coverUrl} w={20} h={14} /> });
    const col = d.collection;
    const right: [number, Seg[]][] = [
      [5, [s("1 PHOTO", "w")]],
      [6, [s(rfit(eur(d.case.priceCents), 16), "y")]],
      [8, [s("10 PHOTOS", "w")]],
      [9, [s(discount > 0 ? `-${discount}%` : "", "g"), s(rfit(eur(d.case.bundlePriceCents), discount > 0 ? 16 - `-${discount}%`.length : 16), "y")]],
      [11, [s("COLLECTION", "w")]],
      [12, col ? [s(rfit(`${col.owned}/${col.total}`, 6), "c"), s(" "), s(" ".repeat(Math.round((col.owned / col.total) * 9)), "w", { bg: "g" }), s(" ".repeat(9 - Math.round((col.owned / col.total) * 9)), "w", { bg: "b" })] : [s("VIERGE", "c")]],
      [14, [s("ÉCLATS", "w"), s(rfit(String(col?.shardBalance ?? 0), 10), "m")]],
      [16, [s(fit(clean(d.case.name), 17), "c")]],
    ];
    for (const [r, segs] of right) at(lines, r, L(s(" ".repeat(22)), ...segs));
    if (excluded) at(lines, 20, L(s(" PAUSE ACTIVE ", "w", { bg: "r", flash: true }), s(` JUSQU'AU ${new Date(excluded).toLocaleDateString("fr-FR")}`, "r")));
    else if (!d.case.active) at(lines, 20, L(s(" TIRAGE FERMÉ ", "w", { bg: "r" })));
    else wrap("Tirer = livraison immédiate, sans rétractation. Hasard, aucune valeur monétaire. Mentions: 888.", 38).slice(0, 3).forEach((t, i) => at(lines, 20 + i, L(s(` ${t}`, "c"))));
  }

  if (ctl.sub === 2) {
    at(lines, 5, { s: [s(" FICHE TECHNIQUE", "w")], bg: "m" });
    at(lines, 7, L(s(" RARETÉ        PHOTOS    TAUX  GARANTI", "c")));
    d.rarities.forEach((r, i) => {
      const c = tone(r.color);
      at(lines, 8 + i, L(s(" "), s(" ", "w", { bg: c }), s(` ${fit(clean(r.label).toUpperCase(), 12)}`, ink(c)), s(rfit(String(r.photoCount), 6), "w"), s(rfit(pctT(r.baseRate), 8), "y"), s(rfit(pctT(r.consolidatedRate), 9), "g")));
    });
    const after = 9 + d.rarities.length;
    wrap("GARANTI: taux réel une fois les paliers de garantie comptés. Tirage aléatoire, sans valeur monétaire.", 38).forEach((t, i) => at(lines, after + i, L(s(` ${t}`, "w"))));
    at(lines, after + 4, L(s(" Probabilités publiées ", "c", { href: "/legal/jeu-responsable" }), s("...........", "b"), s(" 888", "y", { go: 888 })));
  }

  if (ctl.sub === 3) {
    let r = 5;
    if (pity.length) {
      at(lines, r, { s: [s(" COMPTEUR", "k")], bg: "y" }); r += 2;
      for (const p of pity) {
        const c = tone(p.color), n = 30, done = Math.round(((p.every - p.left) / p.every) * n);
        at(lines, r, L(s(` ${clean(p.label).toUpperCase()}`, ink(c)), s(` GARANTI DANS ${p.left}`, "w")));
        at(lines, r + 1, L(s(" "), s(" ".repeat(done), "w", { bg: c }), s(" ".repeat(n - done), "w", { bg: "b" }), s(` ${p.every - p.left}/${p.every}`, "w")));
        r += 3;
      }
    }
    if (previews.length) {
      at(lines, r, { s: [s(" APERÇUS", "k")], bg: "c" });
      previews.forEach((p, i) => {
        gfx.push({ key: `pv${p.id}`, x: 1 + i * 13, y: r + 2, w: 12, h: 6, el: <Mosaic src={p.previewUrl} w={12} h={6} /> });
        const c = tone(p.rarity.color);
        at(lines, r + 8, { s: [...(lines[r + 7]?.s ?? []), s(` ${fit(clean(p.rarity.label).toUpperCase(), 12)}`, ink(c))] });
      });
    }
  }

  const sp = ctl.cols.findIndex((c) => c.slug === d.series.slug);
  const fast: Fast[] = [
    { t: "Tirer 1", act: () => job(1), off: blocked },
    { t: "Tirer 10", act: () => job(10), off: blocked },
    { t: "Collect.", go: sp < 0 ? 300 : 301 + sp },
    { t: "Tirages", go: 200 },
  ];
  return <Body lines={lines} gfx={gfx} subs={subs} rotate={9000} status={[s(` ${eur(d.case.priceCents)} LA PHOTO`, "y")]} fast={fast} />;
}

/* ---------- 300: collection ---------- */

export function Collections() {
  const ctl = useTT();
  const lines = blank(22);
  at(lines, 1, band("Collection", "m", "w"));
  if (!ctl.cols.length) {
    at(lines, 5, L(s(" AUCUNE SÉRIE ENTAMÉE", "w")));
    at(lines, 7, leader("Voir les tirages", 200, "c"));
  }
  ctl.cols.slice(0, 18).forEach((c, i) => {
    const p = 301 + i, n = 8, done = Math.round((c.owned / c.total) * n);
    at(lines, 4 + i, L(s(` ${p} `, "y", { go: p }), s(fit(clean(c.title), 20), i % 2 ? "c" : "w", { go: p }), s(rfit(`${c.owned}/${c.total}`, 6), "w"), s(" "), s(" ".repeat(done), "w", { bg: "g" }), s(" ".repeat(n - done), "w", { bg: "b" })));
  });
  return <Body lines={lines} status={who(ctl)} fast={[{ t: "Index", go: 100 }, { t: "Tirages", go: 200 }, { t: "Carnet", go: 400 }, { t: "Mentions", go: 888 }]} />;
}

export function CollectionPage({ slug }: { slug: string }) {
  const ctl = useTT();
  const [col, setCol] = useState<Collection | null>(null);
  const [zoom, setZoom] = useState<Photo | null>(null);
  useEffect(() => { api<Collection>(`/api/series/${slug}/collection`).then(setCol).catch(() => {}); }, [slug, ctl.version]);
  const lines = blank(22);
  if (!col) return <Body lines={lines} />;

  const kase = ctl.cases.find((c) => c.series.slug === slug);
  const craft = col.craftCases[0];
  const fast: Fast[] = [
    craft ? { t: `Éclats ${craft.cost}`, off: col.shardBalance < craft.cost, act: () => ctl.develop({ kind: "craft", slug: craft.slug, quantity: 1, seriesSlug: slug, caseName: clean(craft.name), from: colPage(ctl.cols, slug) }) } : null,
    kase ? { t: "Tirer", go: casePage(ctl.cases, kase.slug) } : null,
    { t: "Liste", go: 300 },
    { t: "Index", go: 100 },
  ];

  if (zoom) {
    const t = tierOf(col.tiers, zoom.rarity), c = tone(t.color);
    const src = zoom.imageUrl;
    at(lines, 1, { s: [s(` ${clean(t.label).toUpperCase()}`, onBand(c))], bg: c, dh: true });
    at(lines, 20, L(s(` N° ${frameNo(zoom.number)} `, "y"), s(fit(clean(zoom.title), 26), "w"), s(zoom.quantity > 1 ? ` x${zoom.quantity}` : "", "m")));
    at(lines, 21, L(s(" RÉVÉLER: touche ? ou jaune", "c")));
    return (
      <Body
        lines={lines}
        gfx={[{ key: `z${zoom.id}`, x: 6, y: 3, w: 28, h: 17, el: <Reveal src={src} kind={zoom.kind} w={28} h={17} /> }]}
        fast={[null, null, { t: "Révéler", act: ctl.toggleReveal }, { t: "Retour", act: () => setZoom(null) }]}
      />
    );
  }

  const per = 12;
  const subs = Math.max(1, Math.ceil(col.photos.length / per));
  const page = col.photos.slice((ctl.sub - 1) * per, ctl.sub * per);
  at(lines, 1, band(fit(clean(col.series.title), 37), "m", "w"));
  at(lines, 3, L(s(` ${col.owned}/${col.total} PHOTOS`, "c"), s(`  ${col.shardBalance} ÉCLATS  `, "m"), col.completedAt ? s(" COMPLÈTE ", "k", { bg: "y", flash: true }) : s("")));
  const gfx: Gfx[] = [];
  for (let row = 0; row < 3; row++) {
    const ps = page.slice(row * 4, row * 4 + 4);
    if (!ps.length) break;
    const y = 5 + row * 6;
    const mk = (p: Photo) => !p.removed && p.quantity > 0 ? (p.thumbUrl ?? p.imageUrl) : null;
    for (let k = 0; k < 4; k++) at(lines, y + k, { s: ps.flatMap((p) => [s(" ".repeat(9), "w", { bg: mk(p) ? "k" : "b" }), s(" ")]) });
    at(lines, y + 4, {
      s: ps.flatMap((p) => {
        const c = tone(tierOf(col.tiers, p.rarity).color);
        const tag = `${frameNo(p.number)}${p.isBonus ? "B" : ""}`;
        return [s(" ", "w", { bg: c }), s(fit(` ${tag}${p.quantity > 1 ? ` x${p.quantity}` : ""}`, 8), mk(p) ? "w" : "b"), s(" ")];
      }),
    });
    ps.forEach((p, k) => {
      const src = mk(p);
      if (!src) return;
      gfx.push({
        key: p.id, x: k * 10, y, w: 9, h: 4,
        el: <button type="button" className="tt-thumb" onClick={() => setZoom(p)} aria-label={`Voir ${p.title}`}><Mosaic src={src} kind={p.thumbUrl ? "image" : p.kind} w={9} h={4} /></button>,
      });
    });
  }
  return <Body lines={lines} gfx={gfx} subs={subs} status={[s(" CLIC SUR UNE PHOTO POUR LA VOIR", "c")]} fast={fast} />;
}

/** The mosaic, then the real photo once REVEAL is pressed (the set's "?" key). */
export function Reveal({ src, kind, w, h }: { src: string | null; kind: Photo["kind"]; w: number; h: number }) {
  const { reveal } = useTT();
  return (
    <div className={`tt-reveal${reveal ? " shown" : ""}`}>
      <Mosaic src={src} kind={kind} w={w} h={h} />
      {src && reveal && <Media className="tt-real" src={src} kind={kind} alt="" />}
    </div>
  );
}

/* ---------- 400: carnet ---------- */

type Hist = HistoryItem & { caseName: string };
const when = new Intl.DateTimeFormat("fr-FR", { day: "2-digit", month: "2-digit", hour: "2-digit", minute: "2-digit" });

export function Carnet() {
  const ctl = useTT();
  const [rows, setRows] = useState<Hist[] | null>(null);
  useEffect(() => { api<{ openings: Hist[] }>("/api/me/history").then((r) => setRows(r.openings)).catch(() => setRows([])); }, []);
  const me = ctl.me!;
  const st = me.stats, limit = me.weeklySpendLimitCents;
  const lines = blank(22);
  at(lines, 1, band(`Carnet de @${me.username}`, "g", "k"));
  at(lines, 3, L(s(" TIRAGES   ", "c"), s(rfit(String(st.openings), 6), "y"), s("   PHOTOS   ", "c"), s(rfit(`${st.distinctPhotos}/${st.totalPhotos}`, 9), "y")));
  at(lines, 4, L(s(" ÉCLATS    ", "c"), s(rfit(String(st.shards), 6), "m"), s("   SÉRIES   ", "c"), s(rfit(`${st.completedSeries} FINIES`, 9), "y")));
  at(lines, 5, L(s(" DÉPENSÉ   ", "c"), s(rfit(eur(st.totalSpentCents), 10), "y")));
  at(lines, 6, L(s(" SEMAINE   ", "c"), s(rfit(eur(me.weeklySpentCents), 10), "y"), s(limit != null ? ` SUR ${eur(limit)}` : " SANS PLAFOND", "w")));
  at(lines, 7, L(s(" Plafond, pause: app actuelle ", "g", { href: "/" }), s("...... /", "b")));
  at(lines, 9, { s: [s(" DATE        PHOTO             RARETÉ", "w")], bg: "b" });
  const per = 12;
  const list = rows ?? [];
  const subs = Math.max(1, Math.ceil(list.length / per));
  list.slice((ctl.sub - 1) * per, ctl.sub * per).forEach((r, i) => {
    const c = tone(r.rarity.color);
    at(lines, 10 + i, L(s(` ${when.format(new Date(r.at)).replace(" ", " ")}`, "w"), s(` ${frameNo(r.photo.number)} `, "y"), s(fit(clean(r.photo.title), 14), "c"), s(` ${fit(clean(r.rarity.label).toUpperCase(), 7)}`, ink(c)), s(r.isNew ? " N" : " +", r.isNew ? "g" : "m")));
  });
  if (rows && !rows.length) at(lines, 11, L(s(" RIEN DE TIRÉ POUR L'INSTANT", "w")));
  return <Body lines={lines} subs={subs} status={[s(" N = NOUVELLE  + = DOUBLE", "c")]} fast={[{ t: "Index", go: 100 }, { t: "Tirages", go: 200 }, { t: "Collect.", go: 300 }, { t: "Mentions", go: 888 }]} />;
}

/* ---------- 888: legal ---------- */

export function Mentions() {
  const lines = blank(22);
  at(lines, 1, band("888 Mentions", "w", "k"));
  let r = 3;
  for (const [t, c] of [
    ["Service réservé aux personnes majeures.", "y"],
    ["Les tirages sont aléatoires. Les photos n'ont aucune valeur monétaire. Paiement simulé en local.", "w"],
    ["Une photo est livrée dès qu'elle est tirée: après l'avis du premier tirage, le droit de rétractation ne s'applique plus.", "w"],
  ] as const) {
    for (const l of wrap(t, 38)) at(lines, r++, L(s(` ${l}`, c)));
    r++;
  }
  at(lines, r++, L(s(" Conditions générales ", "c", { href: "/legal/cgv" }), s("............", "b"), s(" CGV", "y", { href: "/legal/cgv" })));
  at(lines, r++, L(s(" Probabilités, jeu responsable ", "c", { href: "/legal/jeu-responsable" }), s("...", "b"), s(" 18+", "y")));
  r++;
  at(lines, r++, L(s(" JOUEURS INFO SERVICE", "w", { bg: "r" }), s(" 09 74 75 13 13", "y")));
  at(lines, r++, L(s(" Appel non surtaxé, 7 jours sur 7.", "w")));
  r++;
  at(lines, r, L(s(" Revenir à l'app actuelle ", "g", { href: "/" }), s(".........", "b"), s(" /", "y")));
  return <Body lines={lines} fast={[{ t: "Index", go: 100 }, { t: "Tirages", go: 200 }, { t: "Collect.", go: 300 }, { t: "Carnet", go: 400 }]} />;
}

/* ---------- Unknown page, door, waiver ---------- */

export function Nothing({ page }: { page: number }) {
  const lines = blank(22);
  at(lines, 9, { s: [s(` PAGE ${page}`, "y")], dh: true });
  at(lines, 12, L(s(" Aucune transmission sur cette page.", "w")));
  at(lines, 14, leader("Index", 100, "c"));
  return <Body lines={lines} fast={[{ t: "Index", go: 100 }, { t: "Tirages", go: 200 }, null, { t: "Mentions", go: 888 }]} />;
}

export function Door({ onIn }: { onIn: () => void }) {
  const [busy, setBusy] = useState(false);
  const enter = async () => {
    if (busy) return;
    setBusy(true);
    try { await api("/api/auth/dev-bypass", { method: "POST", headers: { "Content-Type": "application/json" }, body: "{}" }); onIn(); } catch { setBusy(false); }
  };
  const lines = blank(22);
  for (let r = 1; r <= 4; r++) at(lines, r, { s: [], bg: "b" });
  at(lines, 7, { s: [s(" ACCÈS RÉSERVÉ  18+ ", "w", { flash: true })], bg: "r", dh: true });
  at(lines, 10, L(s(" Service de tirage de photos de", "w")));
  at(lines, 11, L(s(" créateurs. Pas de compte ouvert sur", "w")));
  at(lines, 12, L(s(" ce poste.", "w")));
  at(lines, 14, L(s(" ENTRER ", "k", { bg: "r", act: enter }), s(" compte de test local", "w")));
  at(lines, 16, L(s(" CONNEXION ", "k", { bg: "g", href: "/" }), s(" avec votre compte", "w")));
  return <Body lines={lines} gfx={[{ key: "mast", x: 0, y: 1, w: 40, h: 4, el: <Masthead word="ONLYCASE" w={40} h={4} /> }]} fast={[{ t: "Entrer", act: enter, off: busy }, { t: "Connexion", href: "/" }, null, { t: "Mentions", go: 888 }]} />;
}

export function Waiver({ onOk, onCancel }: { onOk: () => void; onCancel: () => void }) {
  const [ticked, setTicked] = useState(false);
  const [busy, setBusy] = useState(false);
  const ok = async () => {
    if (!ticked || busy) return;
    setBusy(true);
    try { await api("/api/me/withdrawal-waiver", { method: "POST" }); onOk(); } catch { setBusy(false); }
  };
  const toggle = () => setTicked((t) => !t);
  const lines = blank(22);
  at(lines, 1, band("Avant le premier tirage", "r", "y"));
  let r = 4;
  for (const l of wrap("La photo vous est livrée dès qu'elle est tirée. Pour la recevoir tout de suite, la loi vous demande de renoncer au délai de rétractation de 14 jours.", 38)) at(lines, r++, L(s(` ${l}`, "w")));
  r++;
  wrap("Je demande la livraison immédiate du contenu numérique et je renonce à mon droit de rétractation.", 33).forEach((l, i) => {
    at(lines, r + i, L(i === 0 ? s(ticked ? " [X] " : " [ ] ", ticked ? "g" : "y", { act: toggle }) : s("     "), s(l, ticked ? "g" : "c", { act: toggle })));
  });
  r += 4;
  at(lines, r, L(s(" Conditions générales ", "c", { href: "/legal/cgv" }), s("............", "b"), s(" CGV", "y", { href: "/legal/cgv" })));
  return (
    <Body
      lines={lines}
      status={[s(ticked ? " ROUGE POUR CONTINUER" : " VERT POUR COCHER", ticked ? "r" : "g", { flash: !ticked })]}
      fast={[{ t: "Continuer", act: ok, off: !ticked || busy }, { t: ticked ? "Décocher" : "Cocher", act: toggle }, null, { t: "Annuler", act: onCancel }]}
    />
  );
}
