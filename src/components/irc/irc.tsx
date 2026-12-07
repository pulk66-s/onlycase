"use client";
/* eslint-disable @next/next/no-img-element -- media are served by /api/photos as-is, next/image adds nothing here */

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { api, PITY_DISABLED, randomClientSeed, tierOf, type CaseData, type Collection, type HistoryItem, type MarketCase, type MyCollection, type Opening, type OpenResult, type Profile, type RecoCase, type RecoReason } from "../types";
import { eur, frameNo, pct } from "../lab/shared";
import { Ansi, Banner, Dcc, LineView, Received, Spin, type Line } from "./lines";
import { bar, BOT, COMMANDS, fileName, hashOf, nickOf, parseWin, SERVER, stamp, wait, type WinId } from "./lib";
import { creditedOr } from "@/lib/draw/duplicates";

type Theme = "mirc" | "irssi";
type Chan = { d: CaseData; col: Collection | null; topic?: ReactNode };
type Job = { kind: "open" | "craft"; slug: string; quantity: 1 | 10; win: WinId; label: string };
type View = { src: string; kind: Opening["photo"]["kind"]; title: string; file: string };

const THEME_KEY = "oc-irc-theme";
const FR_ERRORS: Record<string, string> = {
  SPEND_LIMIT_REACHED: "plafond hebdomadaire atteint, plus de tirage cette semaine.",
  TEST_BUDGET_INSUFFICIENT: "budget de test insuffisant.",
  INSUFFICIENT_SHARDS: "pas assez d'éclats.",
  AGE_NOT_VERIFIED: "âge non vérifié, achat impossible.",
  SELF_EXCLUDED: "pause en cours, tirage bloqué.",
};
const REASON: Record<RecoReason["kind"], (r: RecoReason) => string> = {
  continue: (r) => (r.kind === "continue" ? `${r.owned}/${r.total}, à finir` : ""),
  creator: (r) => (r.kind === "creator" ? `tu suis ${r.displayName.replace(/^\[Bot\]\s*/, "")}` : ""),
  trending: () => "ça tourne",
  new: () => "nouveau",
};
/** Syntax, what a click runs, what it does. */
const HELP: [string, string, string][] = [
  ["/list [mot]", "/list", "les canaux ouverts, un par bobine"],
  ["/join #canal", "/list", "entrer dans un canal"],
  ["/open", "/open", "tirer une pose (!open marche aussi)"],
  ["/open 10", "/open 10", "tirer une planche de dix"],
  ["/craft [n]", "/craft", "tirer avec tes éclats"],
  ["/collection", "/collection", "ta collection, ici ou par série"],
  ["/whois [pseudo]", "/whois me", "ton profil, ou celui d'un autre"],
  ["/log", "/log", "tes derniers tirages, en privé avec Croupier"],
  ["/jeu", "/jeu", "plafond, pause, jeu responsable"],
  ["/theme", "/theme", "basculer classique / terminal"],
  ["/part", "/part", "quitter le canal"],
  ["/clear", "/clear", "vider la fenêtre"],
];

const isLater = (iso: string | null) => !!iso && new Date(iso).getTime() > Date.now();
const winName = (w: WinId) => (w === "status" ? SERVER : w === "=croupier" ? BOT : w);
const discountOf = (c: { priceCents: number; bundlePriceCents: number }) => Math.round((1 - c.bundlePriceCents / (c.priceCents * 10)) * 100);
const ink = (hex: string) => {
  const m = /^#?([0-9a-f]{6})$/i.exec(hex);
  if (!m) return "#000";
  const n = parseInt(m[1], 16);
  return ((n >> 16) * 299 + ((n >> 8) & 255) * 587 + (n & 255) * 114) / 1000 > 140 ? "#000" : "#fff";
};

/** A rarity the way a client paints a coloured background: ^K1,8 Légendaire ^O */
function Tier({ t }: { t: { label: string; color: string } }) {
  return <span className="irc-tier" style={{ background: t.color, color: ink(t.color) }}>{t.label}</span>;
}

/** OnlyCase as an IRC network: one channel per case, a dealer bot, the collection printed in the buffer. */
export function Irc() {
  const [me, setMe] = useState<Profile | "out" | null>(null);
  const [theme, setTheme] = useState<Theme>("mirc");
  const [active, setActive] = useState<WinId>("status");
  const [wins, setWins] = useState<WinId[]>(["status"]);
  const [buffers, setBuffers] = useState<Partial<Record<WinId, Line[]>>>({});
  const [act, setAct] = useState<Partial<Record<WinId, number>>>({});
  const [chans, setChans] = useState<Record<string, Chan>>({});
  const [cases, setCases] = useState<MarketCase[] | null>(null);
  const [view, setView] = useState<View | null>(null);
  const [waiver, setWaiver] = useState<Job | null>(null);
  const [drawer, setDrawer] = useState<"tree" | "nicks" | null>(null);
  const [quake, setQuake] = useState(false);
  /** Bumped on every command: the buffer jumps back to the bottom to show the answer. */
  const [stick, setStick] = useState(0);
  const [now, setNow] = useState(() => Date.now());
  const router = useRouter();

  const seq = useRef(0);
  const activeRef = useRef<WinId>("status");
  const joined = useRef(new Set<string>());
  const busy = useRef(false);
  const greeted = useRef(false);
  const meRef = useRef<Profile | null>(null);
  const casesRef = useRef<MarketCase[] | null>(null);
  const chansRef = useRef<Record<string, Chan>>({});
  useEffect(() => { activeRef.current = active; }, [active]);
  useEffect(() => { meRef.current = me && me !== "out" ? me : null; }, [me]);
  useEffect(() => { casesRef.current = cases; }, [cases]);
  useEffect(() => { chansRef.current = chans; }, [chans]);

  /* ---------- Buffers ---------- */

  const push = useCallback((w: WinId, l: Omit<Line, "id" | "at">) => {
    const line = { ...l, id: ++seq.current, at: Date.now() } as Line;
    setBuffers((b) => ({ ...b, [w]: [...(b[w] ?? []), line].slice(-600) }));
    setWins((ws) => (ws.includes(w) ? ws : [...ws, w]));
    if (w !== activeRef.current) {
      const level = l.hl ? 3 : l.kind === "msg" || l.kind === "act" ? 2 : 1;
      setAct((a) => ({ ...a, [w]: Math.max(a[w] ?? 0, level) }));
    }
  }, []);
  const info = useCallback((w: WinId, body: ReactNode, tone?: string) => push(w, { kind: "info", body, tone }), [push]);
  const bot = useCallback((w: WinId, body: ReactNode, extra: Partial<Line> = {}) => push(w, { kind: "msg", nick: BOT, mode: "%", body, ...extra }), [push]);
  const notice = useCallback((w: WinId, body: ReactNode, nick = BOT) => push(w, { kind: "notice", nick, body }), [push]);
  const raw = useCallback((w: WinId, body: ReactNode) => push(w, { kind: "raw", body }), [push]);

  /* ---------- Session and theme ---------- */

  const loadMe = useCallback(() => fetch("/api/me").then((r) => (r.ok ? r.json() : null)).then((m: Profile | null) => setMe(m ?? "out")).catch(() => setMe("out")), []);
  useEffect(() => { void loadMe(); }, [loadMe]);
  useEffect(() => {
    queueMicrotask(() => {
      try { if (localStorage.getItem(THEME_KEY) === "irssi") setTheme("irssi"); } catch { /* private mode: default theme */ }
    });
    const t = setInterval(() => setNow(Date.now()), 15_000);
    return () => clearInterval(t);
  }, []);
  const switchTheme = useCallback((t?: Theme) => {
    setTheme((cur) => {
      const next = t ?? (cur === "mirc" ? "irssi" : "mirc");
      try { localStorage.setItem(THEME_KEY, next); } catch { /* not remembered, fine */ }
      return next;
    });
  }, []);

  /* ---------- Routing: the hash is the active window ---------- */

  useEffect(() => {
    const sync = () => {
      const w = parseWin(location.hash);
      setActive(w);
      setWins((ws) => (ws.includes(w) ? ws : [...ws, w]));
      setAct((a) => ({ ...a, [w]: 0 }));
      setDrawer(null);
    };
    queueMicrotask(sync);
    window.addEventListener("hashchange", sync);
    return () => window.removeEventListener("hashchange", sync);
  }, []);
  const go = useCallback((w: WinId) => { location.hash = hashOf(w); }, []);

  /* ---------- Channels ---------- */

  const loadChan = useCallback(async (slug: string) => {
    const d = await api<CaseData>(`/api/cases/${slug}`);
    const col = await api<Collection>(`/api/series/${d.series.slug}/collection`).catch(() => null);
    setChans((c) => ({ ...c, [slug]: { ...c[slug], d, col } }));
    return { d, col };
  }, []);

  const printDatasheet = useCallback((w: WinId, d: CaseData) => {
    raw(w, (
      <table className="irc-table">
        <thead><tr><th>Rareté</th><th>Poses</th><th>Taux</th><th>Avec garantie</th></tr></thead>
        <tbody>
          {d.rarities.map((r) => (
            <tr key={r.key}><td><Tier t={r} /></td><td>{r.photoCount}</td><td>{pct(r.baseRate)}</td><td>{pct(r.consolidatedRate)}</td></tr>
          ))}
        </tbody>
      </table>
    ));
    const m = d.me;
    if (m) {
      const rows = [
        { t: d.guaranteeTier, every: d.pity.rareEvery, left: m.rareGuaranteedIn },
        { t: d.topTier, every: d.pity.hard, left: m.legendaryGuaranteedIn },
      ].filter((r) => r.every < PITY_DISABLED);
      for (const r of rows) {
        notice(w, <>Garantie <Tier t={r.t} /> dans <b>{r.left}</b> {r.left > 1 ? "tirages" : "tirage"} <span className="irc-mono-bar">{bar(r.every - r.left, r.every, 16)}</span></>, "ChanServ");
      }
    }
  }, [raw, notice]);

  const join = useCallback(async (slug: string) => {
    const w = `#${slug}` as WinId;
    if (joined.current.has(slug)) return;
    joined.current.add(slug);
    const user = meRef.current;
    if (!user) return;
    push(w, { kind: "info", tone: "join", body: <><b>{user.username}</b> (~{user.username}@membre.onlycase.fr) a rejoint {w}</> });
    try {
      const { d } = await loadChan(slug);
      const by = nickOf(d.creator.displayName);
      info(w, <>Le sujet de {w} est : « {d.series.title} » par {d.creator.displayName.replace(/^\[Bot\]\s*/, "")} · {eur(d.case.priceCents)} la pose · 10 pour {eur(d.case.bundlePriceCents)}</>, "topic");
      info(w, <>Sujet défini par @{by}</>, "topic");
      if (!d.case.active) info(w, <>Mode {w} : <b>+m</b> (canal en pause, plus de tirage)</>, "mode");
      if (d.series.description) notice(w, <>[{w}] {d.series.description}</>, "ChanServ");
      notice(w, <>[{w}] {d.series.photoCount} poses, {d.rarities.length} raretés. Fiche technique :</>, "ChanServ");
      printDatasheet(w, d);
      const owned = d.collection ? `Tu en as ${d.collection.owned}/${d.collection.total}.` : "Tu n'en as encore aucune.";
      bot(w, <>Salut {user.username}. {owned} <Cmd run="/open" /> pour une pose, <Cmd run="/open 10" /> pour une planche de dix.</>);
    } catch (e) {
      info(w, <>Impossible de rejoindre {w} : {(e as Error).message}</>, "err");
    }
  }, [push, info, notice, bot, loadChan, printDatasheet]);

  useEffect(() => {
    if (me && me !== "out" && active.startsWith("#")) queueMicrotask(() => void join(active.slice(1)));
  }, [active, me, join]);

  /* ---------- Welcome (once connected) ---------- */

  useEffect(() => {
    if (!me || me === "out" || greeted.current) return;
    greeted.current = true;
    const s: WinId = "status";
    (async () => {
      info(s, <>Connexion à {SERVER} (6697, TLS)…</>);
      const [all, reco] = await Promise.all([
        api<{ cases: MarketCase[] }>("/api/cases").then((r) => r.cases).catch(() => [] as MarketCase[]),
        api<{ recommendations: RecoCase[] }>("/api/cases/recommended").then((r) => r.recommendations).catch(() => [] as RecoCase[]),
      ]);
      setCases(all);
      info(s, <>Connecté. Bienvenue sur le réseau OnlyCase, <b>{me.username}</b>!~{me.username}@membre.onlycase.fr</>);
      info(s, <>Votre hôte est {SERVER}, version oc-26.10</>);
      notice(s, "Message du jour :", SERVER);
      raw(s, <Banner text="ONLYCASE" color="var(--irc-accent)" />);
      notice(s, <>- Réservé aux 18 ans et plus. Les tirages sont aléatoires et n&apos;ont aucune valeur monétaire.</>, SERVER);
      notice(s, <>- Règles : <Link href="/legal/cgv" target="_blank">CGV</Link> · <Link href="/legal/jeu-responsable" target="_blank">probabilités et jeu responsable</Link> · <Cmd run="/jeu" /></>, SERVER);
      notice(s, <>- {all.length} canaux ouverts, un par bobine. <Cmd run="/list" /> pour les voir.</>, SERVER);
      info(s, "Fin du message du jour.");
      info(s, <><b>{me.username}</b> met le mode <b>+i</b> {me.username}</>, "mode");
      if (reco.length) {
        notice(s, "Canaux pour toi :");
        for (const c of reco.slice(0, 6)) {
          notice(s, <><Cmd run={`/join #${c.slug}`} label={`#${c.slug}`} /> {c.series.title} <span className="irc-dim">({REASON[c.reason.kind](c.reason)})</span></>);
        }
      }
      notice(s, <>Tape <Cmd run="/help" /> pour l&apos;aide. Tout ce qui est souligné se clique.</>);
    })();
  }, [me, info, notice, raw]);

  /* ---------- Draws ---------- */

  const draw = useCallback(async (job: Job) => {
    const user = meRef.current;
    if (!user || busy.current) { if (busy.current) notice(job.win, "Un tirage à la fois."); return; }
    busy.current = true;
    const w = job.win;
    const slow = matchMedia("(prefers-reduced-motion: reduce)").matches ? 0.25 : 1;
    push(w, { kind: "msg", nick: user.username, mode: "+", body: job.kind === "craft" ? `!craft ${job.label}` : job.quantity === 10 ? "!open 10" : "!open" });

    const idem = crypto.randomUUID();
    const url = job.kind === "craft" ? `/api/cases/${job.slug}/craft` : `/api/cases/${job.slug}/open`;
    const call = () => api<OpenResult & { redirectUrl?: string }>(url, {
      method: "POST",
      headers: { "Content-Type": "application/json", "Idempotency-Key": idem },
      body: job.kind === "open" ? JSON.stringify({ quantity: job.quantity }) : undefined,
    });
    // After a seed rotation, the browser picks the client seed once the new hash is published.
    const drawn = call().catch(async (e: Error & { code?: string }) => {
      if (e.code !== "CLIENT_SEED_REQUIRED") throw e;
      await api("/api/fairness/client-seed", { method: "PUT", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ clientSeed: randomClientSeed() }) });
      return call();
    });
    info(w, <>{BOT} lance {job.quantity === 10 ? "dix dés" : "les dés"}… <Spin until={drawn} /></>, "mode");

    try {
      const [r] = await Promise.all([drawn, wait(1400 * slow)]);
      if (r.redirectUrl) { location.href = r.redirectUrl; return; }
      const nick = user.username;
      const best = r.openings.reduce((a, o) => (o.tier.level > a.tier.level ? o : a), r.openings[0]);
      const open = (o: Opening) => setView({ src: o.photo.imageUrl, kind: o.photo.kind, title: o.photo.title, file: fileName(o.photo) });
      const verdict = (o: Opening) => (o.isNew ? <span className="irc-new">nouvelle</span> : <span className="irc-dim">{creditedOr(o, (n) => `doublon, +${n} éclats`, "doublon")}</span>);

      if (r.openings.length === 1) {
        const o = r.openings[0];
        notice(w, <>Aperçu de pose_{frameNo(o.photo.number)} en 256 couleurs :</>);
        raw(w, <Ansi src={o.photo.imageUrl} kind={o.photo.kind} rowMs={55 * slow} />);
        await wait(1700 * slow);
        info(w, <Dcc file={fileName(o.photo)} ms={1100 * slow} />, "dcc");
        await wait(1250 * slow);
        raw(w, <Received src={o.photo.imageUrl} kind={o.photo.kind} title={o.photo.title} onOpen={() => open(o)} />);
        bot(w, (
          <span className={o.tier.level >= 1 ? "irc-loud" : ""}>
            {nick} : N°{frameNo(o.photo.number)} « <span style={o.tier.level >= 1 ? { color: o.tier.color } : undefined}>{o.photo.title}</span> » <Tier t={o.tier} /> {verdict(o)}
          </span>
        ), { hl: o.tier.level >= 2 });
      } else {
        notice(w, "Anti-flood activé : une ligne toutes les 0,4 s. Patience, ça arrive.");
        for (const [i, o] of r.openings.entries()) {
          await wait(400 * slow);
          bot(w, (
            <span className={o === best && o.tier.level >= 1 ? "irc-loud" : ""}>
              [{frameNo(i + 1)}/10] N°{frameNo(o.photo.number)} « {o.photo.title} » <Tier t={o.tier} /> {verdict(o)} <button type="button" className="irc-cmd" onClick={() => open(o)}>[voir]</button>
            </span>
          ));
        }
        const fresh = r.openings.filter((o) => o.isNew).length;
        const shards = r.openings.reduce((a, o) => a + o.shardsGained, 0);
        await wait(300 * slow);
        notice(w, <>Fin du flood. 10 poses, {fresh} {fresh > 1 ? "nouvelles" : "nouvelle"}{shards > 0 ? `, +${shards} éclats` : ""}. Meilleure : <Tier t={best.tier} /></>);
      }

      // The rarer the draw, the louder the channel gets.
      const lv = best.tier.level;
      if (lv >= 2) push(w, { kind: "act", nick: BOT, body: lv >= 4 ? `se lève de sa chaise. ${nick} vient de tirer « ${best.photo.title} ».` : `siffle. Belle pioche, ${nick}.`, hl: true });
      if (lv >= 3) {
        const slug = w.slice(1);
        const topic = <>»» {nick} a tiré « {best.photo.title} » <Tier t={best.tier} /> ««</>;
        info(w, <>{BOT} a changé le sujet en : {topic}</>, "topic");
        setChans((c) => (c[slug] ? { ...c, [slug]: { ...c[slug], topic } } : c));
      }
      if (lv >= 4) {
        info(w, <>{BOT} met le mode <b>+L</b> {nick}</>, "mode");
        info(w, <>Netsplit : {SERVER} &lt;-&gt; legende.onlycase.fr (le canal retient son souffle)</>, "split");
        setQuake(true); setTimeout(() => setQuake(false), 1000);
        await wait(900 * slow);
        raw(w, <Banner text={best.tier.label} color={best.tier.color} />);
        info(w, "Netjoin : tout le monde est revenu.", "join");
      }
      if (r.seriesCompleted) {
        info(w, <>{BOT} met le mode <b>+C</b> {nick} (série complète)</>, "mode");
        raw(w, <Banner text="COMPLET" color="var(--irc-ok)" />);
      }
      notice(w, <>Éclats : {r.shardBalance}. <Cmd run="/open" /> <Cmd run="/open 10" /> <Cmd run="/collection" /></>);
    } catch (e) {
      const err = e as Error & { code?: string };
      info(w, <>{BOT} : {(err.code && FR_ERRORS[err.code]) || err.message}</>, "err");
    } finally {
      busy.current = false;
      if (w.startsWith("#")) void loadChan(w.slice(1)).catch(() => {});
      void loadMe();
    }
  }, [push, info, bot, notice, raw, loadChan, loadMe]);

  const request = useCallback((job: Job) => {
    const user = meRef.current;
    if (!user) return;
    if (isLater(user.selfExcludedUntil)) {
      info(job.win, <>Vous êtes banni de tous les canaux jusqu&apos;au {stamp(user.selfExcludedUntil!)} (auto-exclusion). <Link href="/legal/jeu-responsable" target="_blank">Jeu responsable</Link></>, "err");
      return;
    }
    if (job.kind === "open" && !user.withdrawalWaived) setWaiver(job); else void draw(job);
  }, [info, draw]);

  /* ---------- Printouts: list, collection, whois, log ---------- */

  const printList = useCallback((w: WinId, filter: string) => {
    const all = casesRef.current ?? [];
    const q = filter.toLowerCase();
    const rows = q ? all.filter((c) => `${c.slug} ${c.series.title} ${c.creator.displayName}`.toLowerCase().includes(q)) : all;
    info(w, <>Canal · Poses · Prix · Sujet{q ? ` (filtre « ${filter} »)` : ""}</>);
    raw(w, (
      <table className="irc-table irc-list">
        <tbody>
          {rows.map((c) => (
            <tr key={c.slug}>
              <td><Cmd run={`/join #${c.slug}`} label={`#${c.slug}`} /></td>
              <td>{c.series.photoCount}</td>
              <td>{eur(c.priceCents)}</td>
              <td>{c.series.title} <span className="irc-dim">par {c.creator.displayName.replace(/^\[Bot\]\s*/, "")}</span></td>
            </tr>
          ))}
        </tbody>
      </table>
    ));
    info(w, <>Fin de /LIST ({rows.length} {rows.length > 1 ? "canaux" : "canal"})</>);
  }, [info, raw]);

  const printCollection = useCallback(async (w: WinId, seriesSlug?: string) => {
    if (!seriesSlug) {
      const r = await api<{ collections: MyCollection[] }>("/api/me/collections").catch(() => ({ collections: [] as MyCollection[] }));
      if (!r.collections.length) { notice(w, <>Aucune collection. <Cmd run="/list" /> et tire ta première pose.</>); return; }
      notice(w, "Tes séries :");
      for (const c of r.collections) {
        notice(w, <><span className="irc-mono-bar">{bar(c.owned, c.total, 12)}</span> {c.owned}/{c.total} <Cmd run={`/collection ${c.slug}`} label={c.title} /> <span className="irc-dim">par {c.creator.displayName.replace(/^\[Bot\]\s*/, "")}</span></>);
      }
      return;
    }
    const col = await api<Collection>(`/api/series/${seriesSlug}/collection`).catch(() => null);
    if (!col) { info(w, "Collection introuvable.", "err"); return; }
    const chan = Object.values(chansRef.current).find((c) => c.d.series.slug === seriesSlug);
    const teaser = new Map((chan?.d.previews ?? []).map((p) => [p.id, p.previewUrl]));
    notice(w, <>Collection « {col.series.title} » : {col.owned}/{col.total} poses · {col.shardBalance} éclats{col.completedAt ? " · complète" : ""}</>);
    raw(w, (
      <table className="irc-table irc-col">
        <thead><tr><th>N°</th><th /><th>Pose</th><th>Rareté</th><th>Qté</th></tr></thead>
        <tbody>
          {col.photos.map((p) => {
            const owned = p.quantity > 0;
            const t = tierOf(col.tiers, p.rarity);
            const thumb = owned && !p.removed ? p.thumbUrl ?? (p.kind === "image" ? p.imageUrl : null) : teaser.get(p.id) ?? null;
            return (
              <tr key={p.id} className={owned ? "" : "is-missing"}>
                <td>{frameNo(p.number)}{p.isBonus ? "b" : ""}</td>
                <td className="irc-col-x">{owned ? "[x]" : "[ ]"}</td>
                <td>
                  {owned && !p.removed && p.imageUrl ? (
                    <button type="button" className="irc-thumbrow" onClick={() => setView({ src: p.imageUrl!, kind: p.kind, title: p.title, file: fileName(p) })}>
                      {thumb && <img src={thumb} alt="" draggable={false} />}<span>{p.title}</span>
                    </button>
                  ) : (
                    <span className="irc-thumbrow is-off">{thumb && <img className="is-blur" src={thumb} alt="" draggable={false} />}<span>{owned ? `${p.title} (retirée par la modération)` : "?"}</span></span>
                  )}
                </td>
                <td><Tier t={t} /></td>
                <td>{p.quantity > 1 ? `×${p.quantity}` : ""}</td>
              </tr>
            );
          })}
        </tbody>
      </table>
    ));
    if (col.craftCases.length) {
      col.craftCases.forEach((k, i) => notice(w, (
        <>Tirage aux éclats : {col.shardBalance >= k.cost ? <Cmd run={`/craft ${i + 1}`} label={`/craft ${i + 1}`} /> : <span className="irc-dim">/craft {i + 1}</span>} {k.name}, {k.cost} éclats{col.shardBalance < k.cost ? <span className="irc-dim">, il en manque {k.cost - col.shardBalance}</span> : null}</>
      )));
    }
    info(w, "Fin de /COLLECTION.");
  }, [info, notice, raw]);

  const whois = useCallback((w: WinId, who: string) => {
    const user = meRef.current;
    if (!user) return;
    const target = who.replace(/^[@%+]/, "");
    if (!target || target.toLowerCase() === "me" || target === user.username) {
      const s = user.stats;
      const lim = user.weeklySpendLimitCents;
      const mine = wins.filter((x) => x.startsWith("#"));
      info(w, <><b>{user.username}</b> est ~{user.username}@membre.onlycase.fr * membre depuis {new Date(user.memberSince).toLocaleDateString("fr-FR", { month: "long", year: "numeric" })}</>);
      if (mine.length) info(w, <>{user.username} : sur {mine.map((c) => <span key={c}><Cmd run={`/join ${c}`} label={`+${c}`} /> </span>)}</>);
      info(w, <>{user.username} : {s.openings} tirages, {s.distinctPhotos}/{s.totalPhotos} photos différentes, {s.completedSeries} {s.completedSeries > 1 ? "séries complètes" : "série complète"}</>);
      info(w, <>{user.username} : {s.shards} éclats{s.bestRarity ? <> · meilleure rareté <Tier t={s.bestRarity} /></> : null}</>);
      info(w, <>{user.username} : {eur(s.totalSpentCents)} au total · cette semaine {eur(user.weeklySpentCents)}{lim != null ? <> sur {eur(lim)} <span className="irc-mono-bar">{bar(user.weeklySpentCents, lim, 12)}</span></> : ", sans plafond"}</>);
      if (isLater(user.selfExcludedUntil)) info(w, <>{user.username} : en pause jusqu&apos;au {stamp(user.selfExcludedUntil!)}</>, "err");
      info(w, <>Fin de /WHOIS. <Cmd run="/log" /> <Cmd run="/jeu" /></>);
      return;
    }
    if (target.toLowerCase() === BOT.toLowerCase()) {
      info(w, <><b>{BOT}</b> est un bot * il tire les poses au hasard selon les taux publiés (<Link href="/legal/jeu-responsable" target="_blank">probabilités</Link>)</>);
      info(w, `${BOT} : ne répond pas aux messages privés, sauf pour t'envoyer ton /log`);
      info(w, "Fin de /WHOIS.");
      return;
    }
    const theirs = (casesRef.current ?? []).filter((c) => nickOf(c.creator.displayName).toLowerCase() === target.toLowerCase());
    if (!theirs.length) { info(w, <>{target} : pseudo inconnu.</>, "err"); return; }
    info(w, <><b>{target}</b> est {theirs[0].creator.displayName.replace(/^\[Bot\]\s*/, "")} * créatrice ou créateur, opérateur de ses canaux</>);
    info(w, <>{target} : @ sur {theirs.map((c) => <span key={c.slug}><Cmd run={`/join #${c.slug}`} label={`#${c.slug}`} /> </span>)}</>);
    info(w, "Fin de /WHOIS.");
  }, [info, wins]);

  const printLog = useCallback(async (n: number) => {
    const w: WinId = "=croupier";
    go(w);
    info(w, <>Croupier ouvre une conversation privée. Lecture du carnet… </>);
    const r = await api<{ openings: (HistoryItem & { caseName: string })[] }>("/api/me/history").catch(() => ({ openings: [] }));
    const rows = r.openings.slice(0, n);
    if (!rows.length) { bot(w, "Rien dans ton carnet pour l'instant."); return; }
    bot(w, `Tes ${rows.length} derniers tirages :`);
    raw(w, (
      <table className="irc-table irc-log">
        <thead><tr><th>Date</th><th>N°</th><th>Bobine</th><th>Pose</th><th>Rareté</th><th /></tr></thead>
        <tbody>
          {rows.map((h) => (
            <tr key={h.id}>
              <td>{stamp(h.at)}</td><td>#{String(h.nonce).padStart(4, "0")}</td><td>{h.caseName}</td>
              <td>{frameNo(h.photo.number)} {h.photo.title}</td><td><Tier t={h.rarity} /></td>
              <td>{h.isNew ? <span className="irc-new">nouvelle</span> : <span className="irc-dim">{creditedOr(h, (n) => `+${n} éclats`, "doublon")}</span>}{h.bundle > 1 ? <span className="irc-dim"> · lot</span> : null}</td>
            </tr>
          ))}
        </tbody>
      </table>
    ));
    if (r.openings.length > n) bot(w, <><Cmd run={`/log ${Math.min(r.openings.length, n + 50)}`} label="[plus]" /></>);
  }, [go, bot, raw, info]);

  /* ---------- The command line ---------- */

  const run = useCallback((text: string) => {
    const user = meRef.current;
    const w = activeRef.current;
    const typed = text.trim();
    // Bot triggers work like the commands they stand for.
    const t = typed === "!open" ? "/open" : typed === "!open 10" ? "/open 10" : typed;
    if (!t || !user) return;
    setStick((x) => x + 1);
    const chanSlug = w.startsWith("#") ? w.slice(1) : null;
    const chan = chanSlug ? chansRef.current[chanSlug] : undefined;

    if (!t.startsWith("/")) {
      if (!chanSlug) { info(w, <>Vous n&apos;êtes sur aucun canal. <Cmd run="/list" /></>, "err"); return; }
      push(w, { kind: "msg", nick: user.username, mode: "+", body: t });
      return;
    }
    const [cmd, ...args] = t.slice(1).split(/\s+/);
    const arg = args.join(" ");
    switch (cmd.toLowerCase()) {
      case "help":
        info(w, "Commandes :");
        raw(w, (
          <table className="irc-table irc-help"><tbody>
            {HELP.map(([c, r, d]) => <tr key={c}><td><Cmd run={r} label={c} /></td><td>{d}</td></tr>)}
          </tbody></table>
        ));
        info(w, "Raccourcis : Tab complète, Alt+1…9 change de fenêtre, flèches haut/bas pour l'historique.");
        return;
      case "list": printList(w, arg); return;
      case "join": case "j": {
        const slug = arg.replace(/^#/, "").trim();
        if (!slug) { info(w, <>/join #canal. <Cmd run="/list" /></>, "err"); return; }
        if (!(casesRef.current ?? []).some((c) => c.slug === slug)) { info(w, <>#{slug} : canal inconnu. <Cmd run={`/list ${slug}`} label={`/list ${slug}`} /></>, "err"); return; }
        go(`#${slug}`);
        return;
      }
      case "part": case "leave":
        if (!chanSlug) { info(w, "Vous n'êtes sur aucun canal.", "err"); return; }
        joined.current.delete(chanSlug);
        setWins((ws) => ws.filter((x) => x !== w));
        setBuffers((b) => { const n = { ...b }; delete n[w]; return n; });
        go("status");
        info("status", <><b>{user.username}</b> a quitté {w}</>, "part");
        return;
      case "open": {
        if (!chanSlug || !chan) { info(w, <>Tirer se fait dans un canal. <Cmd run="/list" /></>, "err"); return; }
        if (!chan.d.case.active) { info(w, <>{w} est en pause (+m) : plus de tirage.</>, "err"); return; }
        request({ kind: "open", slug: chan.d.case.slug, quantity: arg === "10" ? 10 : 1, win: w, label: chan.d.case.name });
        return;
      }
      case "craft": {
        if (!chanSlug || !chan) { info(w, <>Les éclats se dépensent dans un canal. <Cmd run="/list" /></>, "err"); return; }
        const col = chan.col;
        if (!col?.craftCases.length) { notice(w, "Pas de tirage aux éclats sur ce canal."); return; }
        const n = Number(arg);
        const k = col.craftCases[n - 1];
        if (!k) { void printCollection(w, col.series.slug); return; }
        if (col.shardBalance < k.cost) { info(w, <>Il te manque {k.cost - col.shardBalance} éclats pour {k.name}.</>, "err"); return; }
        request({ kind: "craft", slug: k.slug, quantity: 1, win: w, label: k.name });
        return;
      }
      case "collection": case "col":
        void printCollection(w, arg || chan?.d.series.slug);
        return;
      case "whois": case "wi": whois(w, arg || "me"); return;
      case "log": void printLog(Math.max(1, Math.min(200, Number(arg) || 20))); return;
      case "jeu": {
        const lim = user.weeklySpendLimitCents;
        info(w, <>18+ · cette semaine {eur(user.weeklySpentCents)}{lim != null ? ` sur ${eur(lim)}` : ", sans plafond"}{isLater(user.selfExcludedUntil) ? ` · en pause jusqu'au ${stamp(user.selfExcludedUntil!)}` : ""}</>);
        info(w, <>Fixer un plafond ou faire une pause : <Link href="/" target="_blank">réglages du compte</Link> · <Link href="/legal/jeu-responsable" target="_blank">jeu responsable</Link> · Joueurs Info Service 09 74 75 13 13</>);
        return;
      }
      case "theme": switchTheme(arg === "terminal" || arg === "irssi" ? "irssi" : arg === "classique" || arg === "mirc" ? "mirc" : undefined); return;
      case "clear": setBuffers((b) => ({ ...b, [w]: [] })); return;
      case "quit": info(w, "Déconnexion (Quit: retour à l'app)"); setTimeout(() => router.push("/"), 500); return;
      default: info(w, <>/{cmd} : commande inconnue. <Cmd run="/help" /></>, "err");
    }
  }, [info, push, raw, notice, go, printList, printCollection, whois, printLog, request, switchTheme, router]);

  // Inline commands in the buffer run through the same command line.
  const runRef = useRef(run);
  useEffect(() => { runRef.current = run; }, [run]);
  useEffect(() => {
    const onRun = (e: Event) => runRef.current((e as CustomEvent<string>).detail);
    window.addEventListener("irc-run", onRun);
    return () => window.removeEventListener("irc-run", onRun);
  }, []);

  /* ---------- Keyboard: Alt+n switches windows, Escape closes ---------- */

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") { if (view) setView(null); else if (drawer) setDrawer(null); return; }
      if (e.altKey && /^Digit[1-9]$/.test(e.code)) {
        const target = wins[Number(e.code.slice(5)) - 1];
        if (target) { e.preventDefault(); go(target); }
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [view, drawer, wins, go]);

  if (me === null) return <div className="irc theme-mirc irc-loading" aria-busy="true" />;
  if (me === "out") return <Door theme={theme} onIn={loadMe} />;

  const slug = active.startsWith("#") ? active.slice(1) : null;
  const chan = slug ? chans[slug] : undefined;
  const lines = buffers[active] ?? [];
  const blockedWhy = !chan ? null : !chan.d.case.active ? "canal en pause (+m)" : isLater(me.selfExcludedUntil) ? `auto-exclusion jusqu'au ${stamp(me.selfExcludedUntil!)}` : null;
  const topic: ReactNode = slug
    ? chan?.topic ?? (chan ? <>« {chan.d.series.title} » par {chan.d.creator.displayName.replace(/^\[Bot\]\s*/, "")} · {eur(chan.d.case.priceCents)} la pose</> : "…")
    : active === "=croupier" ? "Conversation privée avec Croupier (bot)" : <>{SERVER} · 18+ · /help</>;
  const nickCount = chan ? 3 + (chan.col?.photos.length ?? 0) : 0;
  const actList = wins.map((x, i) => ({ x, i, a: act[x] ?? 0 })).filter((y) => y.a > 0 && y.x !== active);

  return (
    <div className={`irc theme-${theme}${quake ? " is-quake" : ""}`}>
      <div className="irc-app">
        <header className="irc-title">
          <button type="button" className="irc-drawer-btn" onClick={() => setDrawer(drawer === "tree" ? null : "tree")} aria-expanded={drawer === "tree"}>Fenêtres</button>
          <span className="irc-title-text">OnlyCase Relay Chat · {me.username} sur {SERVER}</span>
          {slug && <button type="button" className="irc-drawer-btn" onClick={() => setDrawer(drawer === "nicks" ? null : "nicks")} aria-expanded={drawer === "nicks"}>Pseudos</button>}
          <span className="irc-title-ctl" aria-hidden="true"><i /><i /><i /></span>
        </header>
        <nav className="irc-menu" aria-label="Menu">
          <button type="button" onClick={() => run("/list")}>Canaux</button>
          <button type="button" onClick={() => run("/collection")}>Collection</button>
          <button type="button" onClick={() => run("/whois me")}>Profil</button>
          <button type="button" onClick={() => run("/log")}>Carnet</button>
          <button type="button" onClick={() => switchTheme()}>Thème : {theme === "mirc" ? "classique" : "terminal"}</button>
          <button type="button" onClick={() => run("/help")}>Aide</button>
          <Link href="/legal/jeu-responsable" target="_blank">Jeu responsable</Link>
          <Link href="/">Quitter</Link>
        </nav>
        <nav className="irc-switch" aria-label="Fenêtres ouvertes">
          {wins.map((x, i) => (
            <a key={x} href={hashOf(x)} aria-current={x === active ? "page" : undefined} className={`a${act[x] ?? 0}`}>
              <span className="irc-switch-n">{i + 1}</span>{winName(x)}
            </a>
          ))}
        </nav>

        <div className="irc-main">
          <aside className={`irc-tree${drawer === "tree" ? " is-open" : ""}`} aria-label="Serveur et canaux">
            <ul>
              <li>
                <a href={hashOf("status")} aria-current={active === "status" ? "page" : undefined} className={`irc-tree-srv a${act.status ?? 0}`}>{SERVER}</a>
                <ul>
                  {wins.filter((x) => x.startsWith("#")).map((x) => (
                    <li key={x}><a href={hashOf(x)} aria-current={x === active ? "page" : undefined} className={`a${act[x] ?? 0}`}>{x}</a></li>
                  ))}
                  <li><button type="button" className="irc-tree-add" onClick={() => run("/list")}>/list…</button></li>
                </ul>
              </li>
              {wins.includes("=croupier") && (
                <li className="irc-tree-q">
                  <span className="irc-tree-h">Privés</span>
                  <ul><li><a href={hashOf("=croupier")} aria-current={active === "=croupier" ? "page" : undefined} className={`a${act["=croupier"] ?? 0}`}>{BOT}</a></li></ul>
                </li>
              )}
            </ul>
          </aside>

          <section className="irc-win" aria-label={winName(active)}>
            <div className="irc-wtitle">
              <b>{winName(active)}</b>
              {slug && <span className="irc-wmeta"> [{nickCount}] [+nt{chan && !chan.d.case.active ? "m" : ""}]</span>}
              <span className="irc-topic">: {topic}</span>
            </div>

            {slug && chan && (
              <div className="irc-strip">
                <div className="irc-strip-btns">
                  <button type="button" className="irc-btn" disabled={!!blockedWhy} onClick={() => run("/open")}>!open <small>{eur(chan.d.case.priceCents)}</small></button>
                  <button type="button" className="irc-btn" disabled={!!blockedWhy} onClick={() => run("/open 10")}>!open 10 <small>{eur(chan.d.case.bundlePriceCents)}{discountOf(chan.d.case) > 0 ? ` −${discountOf(chan.d.case)} %` : ""}</small></button>
                  <button type="button" className="irc-btn" onClick={() => run("/collection")}>/collection{chan.col ? <small>{chan.col.owned}/{chan.col.total}</small> : null}</button>
                  {!!chan.col?.craftCases.length && <button type="button" className="irc-btn" onClick={() => run("/craft")}>/craft <small>{chan.col.shardBalance} éclats</small></button>}
                </div>
                <p className="irc-fine">
                  {blockedWhy ? <b>Tirage bloqué : {blockedWhy}. </b> : null}
                  Tirer, c&apos;est demander la livraison immédiate et renoncer au droit de rétractation (<Link href="/legal/cgv" target="_blank">CGV</Link>). Hasard, sans valeur monétaire (<Link href="/legal/jeu-responsable" target="_blank">probabilités</Link>). 18+.
                </p>
              </div>
            )}

            <div className="irc-panes">
              <Buffer lines={lines} win={active} stick={`${stick}-${theme}`} onNick={(n) => run(`/whois ${n}`)} />
              {slug && (
                <aside className={`irc-nicks${drawer === "nicks" ? " is-open" : ""}`} aria-label="Pseudos">
                  {chan ? <Nicks chan={chan} me={me.username} onNick={(n) => run(`/whois ${n}`)} onPhoto={setView} /> : <p className="irc-dim">…</p>}
                </aside>
              )}
            </div>

            <div className="irc-status" aria-hidden="true">
              <span>[{new Date(now).toLocaleTimeString("fr-FR", { hour: "2-digit", minute: "2-digit" })}]</span>
              <span>[{me.username}(+i)]</span>
              <span>[{wins.indexOf(active) + 1}:{winName(active)}{slug ? "(+nt)" : ""}]</span>
              {actList.length > 0 && <span>[Act: {actList.map((y) => <b key={y.x} className={`a${y.a}`}>{y.i + 1}{y.x === actList[actList.length - 1].x ? "" : ","}</b>)}]</span>}
              <span className="irc-status-r">[{me.stats.shards} éclats]</span>
            </div>

            <InputLine win={active} wins={wins} nicks={chan ? [chan.d.creator.displayName, BOT, me.username].map(nickOf) : [BOT]} onRun={run} />
          </section>
        </div>
        {drawer && <button type="button" className="irc-scrim" aria-label="Fermer" onClick={() => setDrawer(null)} />}
      </div>

      {waiver && (
        <Dialog title="Avertissement · Croupier" onClose={() => setWaiver(null)}>
          <WaiverBody onCancel={() => setWaiver(null)} onOk={() => { const j = waiver; setWaiver(null); setMe({ ...me, withdrawalWaived: true }); meRef.current = { ...me, withdrawalWaived: true }; void draw(j); }} />
        </Dialog>
      )}
      {view && (
        <Dialog title={`Visionneuse DCC · ${view.file}`} onClose={() => setView(null)} wide>
          <div className="irc-viewer">
            {view.kind === "video" ? <video src={view.src} controls autoPlay muted loop playsInline aria-label={view.title} /> : <img src={view.src} alt={view.title} draggable={false} />}
          </div>
          <p className="irc-viewer-cap">{view.title}</p>
        </Dialog>
      )}
    </div>
  );
}

/** An underlined command in the buffer: clicking it runs it as if typed. */
function Cmd({ run, label }: { run: string; label?: string }) {
  return <button type="button" className="irc-cmd" onClick={() => window.dispatchEvent(new CustomEvent("irc-run", { detail: run }))}>{label ?? run}</button>;
}

/** The scrollback. Sticks to the bottom unless the reader scrolled up. */
function Buffer({ lines, win, stick, onNick }: { lines: Line[]; win: WinId; stick: string; onNick: (n: string) => void }) {
  const box = useRef<HTMLDivElement>(null);
  const inner = useRef<HTMLDivElement>(null);
  const stuck = useRef(true);
  useEffect(() => {
    stuck.current = true;
    const b = box.current;
    if (b) b.scrollTop = b.scrollHeight;
  }, [win, stick]);
  useEffect(() => {
    const b = box.current, i = inner.current;
    if (!b || !i) return;
    const ro = new ResizeObserver(() => { if (stuck.current) b.scrollTop = b.scrollHeight; });
    ro.observe(i);
    return () => ro.disconnect();
  }, []);
  return (
    <div
      className="irc-buf"
      ref={box}
      role="log"
      aria-live="polite"
      tabIndex={0}
      onScroll={(e) => { const b = e.currentTarget; stuck.current = b.scrollHeight - b.scrollTop - b.clientHeight < 48; }}
    >
      <div ref={inner} className="irc-buf-in">
        {lines.map((l) => <LineView key={l.id} l={l} onNick={onNick} />)}
      </div>
    </div>
  );
}

/** Ops, the bot, you, then the photos of the series as if they were in the channel. */
function Nicks({ chan, me, onNick, onPhoto }: { chan: Chan; me: string; onNick: (n: string) => void; onPhoto: (v: View) => void }) {
  const { d, col } = chan;
  const op = nickOf(d.creator.displayName);
  return (
    <>
      <ul className="irc-nicklist">
        <li><button type="button" onClick={() => onNick(op)}><span className="irc-mode">@</span>{op}</button></li>
        <li><button type="button" onClick={() => onNick(BOT)}><span className="irc-mode">%</span>{BOT}</button></li>
        <li><button type="button" onClick={() => onNick(me)}><span className="irc-mode">+</span>{me}</button></li>
      </ul>
      {col && (
        <>
          <p className="irc-nicks-h">poses {col.owned}/{col.total}</p>
          <ul className="irc-nicklist irc-photos">
            {col.photos.map((p) => {
              const t = tierOf(col.tiers, p.rarity);
              const owned = p.quantity > 0 && !p.removed && p.imageUrl;
              return (
                <li key={p.id} style={{ "--tc": t.color } as React.CSSProperties}>
                  {owned ? (
                    <button type="button" onClick={() => onPhoto({ src: p.imageUrl!, kind: p.kind, title: p.title, file: fileName(p) })} title={`${p.title}, ${t.label}`}>
                      <i className="irc-dot" />{frameNo(p.number)}_{nickOf(p.title).toLowerCase()}{p.quantity > 1 ? <small> ×{p.quantity}</small> : null}
                    </button>
                  ) : (
                    <span className="is-away" title={`${t.label}, pas encore tirée`}><i className="irc-dot" />{frameNo(p.number)}_???</span>
                  )}
                </li>
              );
            })}
          </ul>
        </>
      )}
    </>
  );
}

/** The command line: history with arrows, Tab completes commands, channels and nicks. */
function InputLine({ win, wins, nicks, onRun }: { win: WinId; wins: WinId[]; nicks: string[]; onRun: (t: string) => void }) {
  const [v, setV] = useState("");
  const hist = useRef<string[]>([]);
  const pos = useRef(-1);
  const tab = useRef<{ base: string; list: string[]; i: number } | null>(null);
  const ref = useRef<HTMLInputElement>(null);
  const channels = useMemo(() => wins.filter((x) => x.startsWith("#")), [wins]);

  useEffect(() => { if (matchMedia("(pointer: fine)").matches) ref.current?.focus(); }, [win]);

  const complete = () => {
    if (!tab.current) {
      const parts = v.split(" ");
      const last = parts[parts.length - 1];
      const pool = last.startsWith("/") && parts.length === 1 ? COMMANDS : last.startsWith("#") ? channels : nicks;
      const list = pool.filter((x) => x.toLowerCase().startsWith(last.toLowerCase()) && x !== last);
      if (!list.length) return;
      tab.current = { base: parts.slice(0, -1).join(" "), list, i: 0 };
    } else tab.current.i = (tab.current.i + 1) % tab.current.list.length;
    const { base, list, i } = tab.current;
    const word = list[i];
    const suffix = !base && !word.startsWith("/") && !word.startsWith("#") ? ": " : " ";
    setV(`${base ? `${base} ` : ""}${word}${suffix}`);
  };

  return (
    <form
      className="irc-input"
      onSubmit={(e) => {
        e.preventDefault();
        if (!v.trim()) return;
        hist.current = [v, ...hist.current].slice(0, 50);
        pos.current = -1;
        onRun(v);
        setV("");
      }}
    >
      <label htmlFor="irc-in" className="irc-prompt">[{winName(win)}]</label>
      <input
        id="irc-in"
        ref={ref}
        value={v}
        autoComplete="off"
        spellCheck={false}
        enterKeyHint="send"
        placeholder={win.startsWith("#") ? "!open, /help…" : "/list, /help…"}
        onChange={(e) => { setV(e.target.value); tab.current = null; }}
        onKeyDown={(e) => {
          if (e.key === "Tab") { e.preventDefault(); complete(); return; }
          if (e.key === "ArrowUp" && hist.current.length) {
            e.preventDefault();
            pos.current = Math.min(hist.current.length - 1, pos.current + 1);
            setV(hist.current[pos.current]);
          } else if (e.key === "ArrowDown") {
            e.preventDefault();
            pos.current = Math.max(-1, pos.current - 1);
            setV(pos.current < 0 ? "" : hist.current[pos.current]);
          } else if (e.key === "PageUp" || e.key === "PageDown") {
            const b = document.querySelector<HTMLElement>(".irc-buf");
            if (b) { e.preventDefault(); b.scrollBy({ top: (e.key === "PageUp" ? -1 : 1) * b.clientHeight * 0.85 }); }
          }
        }}
      />
      <button type="submit" className="irc-send">Envoyer</button>
    </form>
  );
}

/** A grey dialog window with its title bar; Escape and the close box dismiss it. */
function Dialog({ title, children, onClose, wide = false }: { title: string; children: ReactNode; onClose: () => void; wide?: boolean }) {
  return (
    <div className="irc-modal-wrap" onClick={onClose}>
      <div className={`irc-dialog${wide ? " is-wide" : ""}`} role="dialog" aria-modal="true" aria-label={title} onClick={(e) => e.stopPropagation()}>
        <div className="irc-dialog-title"><span>{title}</span><button type="button" className="irc-x" onClick={onClose} aria-label="Fermer">x</button></div>
        <div className="irc-dialog-body">{children}</div>
      </div>
    </div>
  );
}

/** Withdrawal waiver: required by law before the first paid opening. */
function WaiverBody({ onOk, onCancel }: { onOk: () => void; onCancel: () => void }) {
  const [ticked, setTicked] = useState(false);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const ok = async () => {
    setBusy(true);
    try { await api("/api/me/withdrawal-waiver", { method: "POST" }); onOk(); } catch (e) { setErr((e as Error).message); setBusy(false); }
  };
  return (
    <>
      <p className="irc-warn"><span className="irc-warn-ico" aria-hidden="true">!</span>La photo tirée t&apos;est livrée tout de suite. Pour la recevoir sans attendre, la loi te demande de renoncer au délai de rétractation de 14 jours.</p>
      <label className="irc-checkline">
        <input type="checkbox" checked={ticked} onChange={(e) => setTicked(e.target.checked)} autoFocus />
        <span>Je demande la livraison immédiate du contenu numérique et je renonce à mon droit de rétractation (<Link href="/legal/cgv" target="_blank">CGV</Link>).</span>
      </label>
      {err && <p className="irc-err">{err}</p>}
      <div className="irc-dialog-btns">
        <button type="button" className="irc-btn" disabled={!ticked || busy} onClick={ok}>OK, tirer</button>
        <button type="button" className="irc-btn" onClick={onCancel}>Annuler</button>
      </div>
    </>
  );
}

/** Signed out: the client tries to connect and the server asks who you are. */
function Door({ theme, onIn }: { theme: Theme; onIn: () => void }) {
  const [busy, setBusy] = useState(false);
  const enter = async () => {
    setBusy(true);
    try { await api("/api/auth/dev-bypass", { method: "POST", headers: { "Content-Type": "application/json" }, body: "{}" }); onIn(); } catch { setBusy(false); }
  };
  const [t0] = useState(() => Date.now());
  const lines: Line[] = [
    { id: 1, at: t0, kind: "info", body: `Recherche de ${SERVER}…` },
    { id: 2, at: t0, kind: "info", body: `Connexion à ${SERVER} (6697, TLS)` },
    { id: 3, at: t0, kind: "notice", nick: SERVER, body: "*** Recherche de votre nom d'hôte…" },
    { id: 4, at: t0, kind: "notice", nick: SERVER, body: "*** Ce réseau est réservé aux 18 ans et plus. Identification requise." },
    { id: 5, at: t0, kind: "info", tone: "err", body: "Fermeture du lien : en attente d'identification" },
  ];
  return (
    <div className={`irc theme-${theme}`}>
      <div className="irc-app">
        <header className="irc-title"><span className="irc-title-text">OnlyCase Relay Chat · non connecté</span><span className="irc-title-ctl" aria-hidden="true"><i /><i /><i /></span></header>
        <div className="irc-main">
          <section className="irc-win">
            <div className="irc-wtitle"><b>{SERVER}</b><span className="irc-topic">: non connecté</span></div>
            <div className="irc-panes"><div className="irc-buf"><div className="irc-buf-in">{lines.map((l) => <LineView key={l.id} l={l} onNick={() => {}} />)}</div></div></div>
          </section>
        </div>
      </div>
      <div className="irc-modal-wrap">
        <div className="irc-dialog" role="dialog" aria-modal="true" aria-labelledby="irc-door-t">
          <div className="irc-dialog-title"><span id="irc-door-t">Connexion au serveur</span></div>
          <div className="irc-dialog-body">
            <dl className="irc-form">
              <dt>Serveur</dt><dd>{SERVER}:6697</dd>
              <dt>Réseau</dt><dd>OnlyCase · 18+</dd>
              <dt>Pseudo</dt><dd>attribué à la connexion</dd>
            </dl>
            <div className="irc-dialog-btns">
              <button type="button" className="irc-btn is-tall" disabled={busy} onClick={enter} autoFocus>Connexion <small>compte de test local</small></button>
              <Link className="irc-btn" href="/">S&apos;identifier</Link>
            </div>
            <p className="irc-fine">En te connectant tu confirmes avoir 18 ans ou plus. <Link href="/legal/jeu-responsable" target="_blank">Jeu responsable</Link> · <Link href="/legal/cgv" target="_blank">CGV</Link></p>
          </div>
        </div>
      </div>
    </div>
  );
}
