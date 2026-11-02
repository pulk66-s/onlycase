"use client";

import Link from "next/link";
import { Fragment, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { api, type MarketCase, type MyCollection, type Profile } from "../types";
import { Draw } from "./draw";
import { Carnet, CasePage, CollectionPage, Collections, Cases, Door, Index, Mentions, Nothing, Waiver } from "./pages";
import { Row, s, TT, type Ctl, type Fast, type Job } from "./screen";

const DAYS = ["dim", "lun", "mar", "mer", "jeu", "ven", "sam"];
const MONTHS = ["jan", "fév", "mar", "avr", "mai", "jun", "jul", "aoû", "sep", "oct", "nov", "déc"];
const two = (n: number) => String(n).padStart(2, "0");
const pageOf = (hash: string) => { const n = Number(/^#\/?(\d{3})/.exec(hash)?.[1]); return n >= 100 && n <= 899 ? n : 100; };

type Key = `${number}` | "up" | "down" | "left" | "right" | "red" | "green" | "yellow" | "cyan" | "reveal" | "hold" | "index";
const FAST: Key[] = ["red", "green", "yellow", "cyan"];

/** OnlyCase as a teletext service: 40×25 cells, 8 colours, pages you tune to by number. */
export function Teletext() {
  const [me, setMe] = useState<Profile | "out" | null>(null);
  const [cases, setCases] = useState<MarketCase[]>([]);
  const [cols, setCols] = useState<MyCollection[]>([]);
  const [page, setPage] = useState(100);
  const [sub, setSub] = useState(1);
  const [subs, setSubsState] = useState({ n: 1, rotate: 0 });
  const [typed, setTyped] = useState("");
  const [rolling, setRolling] = useState(true);
  const [hold, setHold] = useState(false);
  const [reveal, setReveal] = useState(false);
  const [job, setJob] = useState<Job | null>(null);
  const [waiver, setWaiver] = useState<Job | null>(null);
  const [version, setVersion] = useState(0);
  const fast = useRef<Fast[]>([]);
  const setFast = useCallback((f: Fast[]) => { fast.current = f; }, []);
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined);

  const loadMe = useCallback(() => fetch("/api/me").then((r) => (r.ok ? r.json() : null)).then((m: Profile | null) => setMe(m ?? "out")).catch(() => setMe("out")), []);
  useEffect(() => { void loadMe(); }, [loadMe]);
  useEffect(() => {
    if (me === null || me === "out") return;
    api<{ cases: MarketCase[] }>("/api/cases").then((r) => setCases(r.cases)).catch(() => {});
  }, [me]);
  useEffect(() => {
    if (me === null || me === "out") return;
    api<{ collections: MyCollection[] }>("/api/me/collections").then((r) => setCols(r.collections)).catch(() => {});
  }, [me, version]);

  /** Tuning in: the header rolls through the pages going by until the one asked for comes round. */
  /** Tuning to another page leaves a draw or the waiver: the draw itself is already recorded server-side. */
  const live = useRef(false);
  useEffect(() => { live.current = !!job || !!waiver; });
  const tune = useCallback((p: number) => {
    if (live.current) { live.current = false; setJob(null); setWaiver(null); setVersion((v) => v + 1); void loadMe(); }
    setPage(p); setSub(1); setReveal(false); setRolling(true); setTyped("");
    clearTimeout(timer.current);
    const slow = matchMedia("(prefers-reduced-motion: reduce)").matches ? 0.2 : 1;
    timer.current = setTimeout(() => setRolling(false), (450 + Math.random() * 750) * slow);
  }, [loadMe]);
  useEffect(() => {
    const sync = () => tune(pageOf(location.hash));
    queueMicrotask(sync);
    window.addEventListener("hashchange", sync);
    return () => window.removeEventListener("hashchange", sync);
  }, [tune]);
  const busy = !!job || !!waiver;
  const go = useCallback((p: number) => {
    if (`#/${p}` === location.hash) tune(p); else location.hash = `#/${p}`;
  }, [tune]);

  const setSubs = useCallback((n: number, rotate = 0) => setSubsState((o) => (o.n === n && o.rotate === rotate ? o : { n, rotate })), []);
  const cur = Math.min(sub, subs.n);
  useEffect(() => {
    if (rolling || hold || !subs.rotate || subs.n < 2) return;
    const t = setTimeout(() => { setSub((x) => (x % subs.n) + 1); setReveal(false); }, subs.rotate);
    return () => clearTimeout(t);
  }, [cur, subs, hold, rolling]);
  // A half-typed page number is forgotten after a while.
  useEffect(() => {
    if (!typed) return;
    const t = setTimeout(() => setTyped(""), 4000);
    return () => clearTimeout(t);
  }, [typed]);

  const profile = me && me !== "out" ? me : null;
  const develop = useCallback((j: Omit<Job, "id">) => {
    const next = { ...j, id: crypto.randomUUID() };
    setSub(1); setReveal(false);
    if (j.kind === "open" && profile && !profile.withdrawalWaived) setWaiver(next); else setJob(next);
  }, [profile]);
  const finish = useCallback(() => { setJob(null); setSub(1); setReveal(false); setVersion((v) => v + 1); void loadMe(); }, [loadMe]);
  const toggleReveal = useCallback(() => setReveal((r) => !r), []);

  const press = useCallback((k: Key) => {
    if (/^\d$/.test(k)) {
      if (busy) return;
      const t = typed + k;
      if (t.length < 3) { setTyped(t); return; }
      const n = Number(t);
      setTyped("");
      if (n >= 100 && n <= 899) go(n);
      return;
    }
    const f = FAST.indexOf(k);
    if (f >= 0) {
      const b = fast.current[f];
      if (!b || b.off) return;
      if (b.go != null) go(b.go); else if (b.href) location.assign(b.href); else b.act?.();
      return;
    }
    if (k === "reveal") setReveal((r) => !r);
    else if (k === "hold") setHold((h) => !h);
    else if (k === "left" || k === "right") { setSub((x) => (k === "right" ? (Math.min(x, subs.n) % subs.n) + 1 : ((Math.min(x, subs.n) + subs.n - 2) % subs.n) + 1)); setReveal(false); }
    else if (busy) return;
    else if (k === "index") go(100);
    else if (k === "up") go(page >= 899 ? 100 : page + 1);
    else if (k === "down") go(page <= 100 ? 899 : page - 1);
  }, [busy, typed, go, subs.n, page]);

  useEffect(() => {
    const map: Record<string, Key> = {
      ArrowUp: "up", ArrowDown: "down", ArrowLeft: "left", ArrowRight: "right", PageUp: "up", PageDown: "down",
      r: "red", g: "green", y: "yellow", c: "cyan", F1: "red", F2: "green", F3: "yellow", F4: "cyan",
      "?": "reveal", h: "hold", i: "index", Escape: "cyan", Home: "index",
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.ctrlKey || e.metaKey || e.altKey) return;
      const k = /^\d$/.test(e.key) ? (e.key as Key) : map[e.key];
      if (!k) return;
      e.preventDefault();
      press(k);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [press]);

  const ctl: Ctl = useMemo(() => ({
    me: profile, cases, cols, version, sub: cur, reveal, toggleReveal, go, setSubs, setFast, develop,
  }), [profile, cases, cols, version, cur, reveal, toggleReveal, go, setSubs, setFast, develop]);

  let screen: React.ReactNode = null;
  if (me === "out") screen = <Door onIn={loadMe} />;
  else if (me && waiver) screen = <Waiver onCancel={() => setWaiver(null)} onOk={() => { const j = waiver; setWaiver(null); setMe({ ...me, withdrawalWaived: true }); setJob(j); }} />;
  else if (me && job) screen = <Draw key={job.id} job={job} onClose={finish} onAgain={() => { setVersion((v) => v + 1); setSub(1); setReveal(false); setJob({ ...job, id: crypto.randomUUID() }); }} />;
  else if (me) {
    const c = cases[page - 201], col = cols[page - 301];
    screen = page === 100 ? <Index />
      : page === 200 ? <Cases />
      : page > 200 && page < 300 && c ? <CasePage key={c.slug} slug={c.slug} />
      : page === 300 ? <Collections />
      : page > 300 && page < 400 && col ? <CollectionPage key={col.slug} slug={col.slug} />
      : page === 400 ? <Carnet />
      : page === 888 ? <Mentions />
      : <Nothing page={page} />;
  }

  return (
    <TT.Provider value={ctl}>
      <div className="tt">
        <div className="tt-set">
          <div className="tt-tube">
            <div className="tt-grid" aria-live="polite">
              <Header page={page} typed={typed} rolling={rolling} hold={hold} />
              {!rolling && me !== null && <Fragment key={job?.id ?? (waiver ? "waiver" : page)}>{screen}</Fragment>}
            </div>
            <div className="tt-scan" aria-hidden="true" />
          </div>
          <p className="tt-brand" aria-hidden="true">ONLYCASE<span>TÉLÉTEXTE</span></p>
        </div>
        <Remote press={press} hold={hold} />
        <footer className="tt-foot">
          <span>18+</span>
          <Link href="/legal/jeu-responsable">Jeu responsable</Link>
          <Link href="/legal/cgv">CGV</Link>
          <Link href="/">Revenir à l&apos;app actuelle</Link>
          <span>Clavier: chiffres, flèches, R V J C, ?, H</span>
        </footer>
      </div>
    </TT.Provider>
  );
}

/** Row 0: page asked for, service name, page being received (rolling while tuning), date and clock. */
function Header({ page, typed, rolling, hold }: { page: number; typed: string; rolling: boolean; hold: boolean }) {
  const [now, setNow] = useState<Date | null>(null);
  const [roll, setRoll] = useState(page);
  useEffect(() => {
    queueMicrotask(() => setNow(new Date()));
    const t = setInterval(() => setNow(new Date()), 1000);
    return () => clearInterval(t);
  }, []);
  useEffect(() => {
    if (!rolling) return;
    const t = setInterval(() => setRoll((r) => { const n = r + 1 + Math.floor(Math.random() * 9); return n > 899 ? 100 + (n % 100) : n; }), 50);
    return () => clearInterval(t);
  }, [rolling]);
  const asked = typed ? typed.padEnd(3, "-") : String(page);
  const date = now ? `${DAYS[now.getDay()]} ${two(now.getDate())} ${MONTHS[now.getMonth()]}` : "          ";
  const time = now ? `${two(now.getHours())}:${two(now.getMinutes())}/${two(now.getSeconds())}` : "        ";
  return (
    <Row r={0} anim={false} line={{ s: [
      s(`P${asked}`, typed ? "g" : "w"), s(hold ? " HOLD " : "  ", "r"), s("ONLYCASE", "k", { bg: "y" }), s(` ${rolling ? roll : page} `, rolling ? "g" : "w"),
      s(date, "w"), s(" "), s(time, "y"),
    ] }} />
  );
}

/** The remote: digits, page up/down, subpages, Fastext, REVEAL and HOLD. */
function Remote({ press, hold }: { press: (k: Key) => void; hold: boolean }) {
  const b = (k: Key, label: string, cls = "", aria?: string) => (
    <button type="button" className={`rc-b ${cls}`} onClick={() => press(k)} aria-label={aria ?? label}>{label}</button>
  );
  return (
    <div className="tt-remote" role="group" aria-label="Télécommande">
      <div className="rc-fast">
        {b("red", "", "rc-red", "Rouge")}{b("green", "", "rc-green", "Vert")}{b("yellow", "", "rc-yellow", "Jaune")}{b("cyan", "", "rc-cyan", "Cyan")}
      </div>
      <div className="rc-pad">
        {(["1", "2", "3", "4", "5", "6", "7", "8", "9"] as Key[]).map((d) => <span key={d}>{b(d, d)}</span>)}
        {b("index", "TXT", "rc-small", "Index, page 100")}{b("0", "0")}{b("reveal", "?", "rc-small", "Révéler")}
      </div>
      <div className="rc-nav">
        {b("left", "◀", "rc-small", "Sous-page précédente")}
        <span className="rc-pp">{b("up", "P+", "rc-small", "Page suivante")}{b("down", "P−", "rc-small", "Page précédente")}</span>
        {b("right", "▶", "rc-small", "Sous-page suivante")}
      </div>
      <div className="rc-row">{b("hold", hold ? "HOLD ●" : "HOLD", `rc-small${hold ? " on" : ""}`, "Bloquer la sous-page")}</div>
    </div>
  );
}
