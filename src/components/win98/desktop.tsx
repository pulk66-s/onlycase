"use client";

import Link from "next/link";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { api, type Collection, type MyCollection, type OpenResult, type Profile } from "../types";
import { eur } from "../lab/shared";
import { CaseProps, Cases, Coll, Notes, Readme, Sys, Trash } from "./apps";
import { Icon, type IconName } from "./icons";
import { BlueScreen, Eula, revealMsg, Setup, Viewer } from "./setup";
import { fileOf, OsProvider, quickOpen, Window, type App, type Job, type Msg, type Os, type Shot, type Win } from "./wm";
import { spareRegular } from "@/lib/draw/foil";
import { creditedOr } from "@/lib/draw/duplicates";

/* ---------- Routing: each main window has its address in the hash ---------- */

const ROUTED = ["cases", "case", "coll", "notes", "trash", "sys", "readme"] as const;

function routeOf(app: App): string | null {
  switch (app.k) {
    case "cases": return "#/caisses";
    case "case": return `#/caisse/${encodeURIComponent(app.slug)}`;
    case "coll": return app.slug ? `#/collection/${encodeURIComponent(app.slug)}` : "#/collection";
    case "notes": return "#/carnet";
    case "trash": return "#/corbeille";
    case "sys": return "#/poste";
    case "readme": return "#/lisez-moi";
    default: return null;
  }
}

function parseRoute(hash: string): App | null {
  const [a, b] = hash.replace(/^#\/?/, "").split("/");
  const slug = b ? decodeURIComponent(b) : null;
  if (a === "caisses") return { k: "cases" };
  if (a === "caisse" && slug) return { k: "case", slug };
  if (a === "collection") return { k: "coll", slug };
  if (a === "carnet") return { k: "notes" };
  if (a === "corbeille") return { k: "trash" };
  if (a === "poste") return { k: "sys" };
  if (a === "lisez-moi") return { k: "readme" };
  return null;
}

let seq = 0;
function idOf(app: App) {
  if (app.k === "case") return `case:${app.slug}`;
  if ((ROUTED as readonly string[]).includes(app.k)) return app.k;
  return `${app.k}:${++seq}`;
}

const TITLE_ICON: Record<App["k"], IconName> = {
  cases: "box", case: "box", coll: "folder", notes: "notes", trash: "trash", sys: "computer", readme: "doc",
  eula: "doc", setup: "box", view: "image", msg: "info",
};

/** Where a new window lands, sized for what it shows; successive windows cascade. */
function place(app: App, n: number): Pick<Win, "x" | "y" | "w" | "h"> {
  const W = innerWidth, H = innerHeight - 30;
  const step = (n % 8) * 26;
  const fit = (w: number, h: number | null, x: number, y: number) => ({
    w: Math.min(w, W - 16), h: h === null ? null : Math.min(h, H - 16),
    x: Math.max(8, Math.min(x, W - Math.min(w, W - 16) - 8)), y: Math.max(8, Math.min(y, H - Math.min(h ?? 200, H - 16) - 8)),
  });
  switch (app.k) {
    case "cases": return fit(820, 560, 104 + step, 18 + step);
    case "coll": return fit(780, 540, 150 + step, 50 + step);
    case "case": return fit(460, 520, W / 2 - 160 + step, 36 + step);
    case "notes": return fit(720, 460, 180 + step, 80 + step);
    case "trash": return fit(640, 420, 210 + step, 100 + step);
    case "sys": return fit(440, 470, W / 2 - 220 + step, 60 + step);
    case "readme": return fit(560, 440, 240 + step, 70 + step);
    case "eula": case "setup": return fit(560, null, W / 2 - 280, H / 2 - 210);
    case "view": return fit(460, 520, 120 + step * 1.4, 24 + step);
    case "msg": return fit(420, null, W / 2 - 210, H / 2 - 110);
  }
}

/* ---------- The desktop ---------- */

/** OnlyCase 98: the member experience as a late-90s desktop. Cases are .cab archives, opening one runs an installation wizard. */
export function Win98() {
  const [me, setMe] = useState<Profile | "out" | null>(null);
  const loadMe = useCallback(() => fetch("/api/me").then((r) => (r.ok ? r.json() : null)).then((m: Profile | null) => setMe(m ?? "out")).catch(() => setMe("out")), []);
  useEffect(() => { void loadMe(); }, [loadMe]);

  if (me === null) return <div className="w98 w98-boot" aria-busy="true"><BootLogo /></div>;
  if (me === "out") return <div className="w98"><Logon onIn={loadMe} /></div>;
  return <Desktop me={me} setMe={setMe} reloadMe={loadMe} />;
}

function Desktop({ me, setMe, reloadMe }: { me: Profile; setMe: (p: Profile) => void; reloadMe: () => void }) {
  const [wins, setWins] = useState<Win[]>([]);
  const [version, setVersion] = useState(0);
  const [start, setStart] = useState(false);
  const [picked, setPicked] = useState<string | null>(null);
  const [bsod, setBsod] = useState<(() => void) | null>(null);
  const [flash, setFlash] = useState(0);
  const [off, setOff] = useState(false);
  const [spares, setSpares] = useState(0);
  const z = useRef(10);
  const opened = useRef(0);

  const top = wins.filter((w) => !w.min).reduce<Win | null>((a, w) => (!a || w.z > a.z ? w : a), null);

  const patch = (id: string, p: Partial<Win>) => setWins((ws) => ws.map((w) => (w.id === id ? { ...w, ...p } : w)));
  const focus = useCallback((id: string) => setWins((ws) => ws.map((w) => (w.id === id ? { ...w, z: ++z.current, min: false } : w))), []);

  const open = useCallback((app: App) => {
    const id = idOf(app);
    setWins((ws) => {
      const had = ws.find((w) => w.id === id);
      if (had) return ws.map((w) => (w.id === id ? { ...w, app, min: false, z: ++z.current } : w));
      return [...ws, { id, app, ...place(app, opened.current++), z: ++z.current, min: false, max: false }];
    });
    const r = routeOf(app);
    if (r && location.hash !== r) location.hash = r;
    setStart(false);
  }, []);

  const close = useCallback((id: string) => {
    setWins((ws) => {
      const rest = ws.filter((w) => w.id !== id);
      const gone = ws.find((w) => w.id === id);
      if (gone && routeOf(gone.app) === location.hash) {
        const next = rest.filter((w) => routeOf(w.app)).sort((a, b) => b.z - a.z)[0];
        history.replaceState(null, "", next ? routeOf(next.app)! : location.pathname);
      }
      return rest;
    });
  }, []);

  // The address bar drives the windows: back and forward reopen what was shown.
  useEffect(() => {
    const sync = () => { const app = parseRoute(location.hash); if (app) open(app); };
    queueMicrotask(sync);
    window.addEventListener("hashchange", sync);
    return () => window.removeEventListener("hashchange", sync);
  }, [open]);

  const alert = useCallback((msg: Msg) => open({ k: "msg", msg }), [open]);
  const view = useCallback((shot: Shot) => open({ k: "view", shot }), [open]);
  const bump = useCallback(() => setVersion((v) => v + 1), []);

  const install = useCallback((j: Omit<Job, "id">) => {
    const job = { ...j, id: crypto.randomUUID() };
    open(job.kind === "open" && !me.withdrawalWaived ? { k: "eula", job } : { k: "setup", job });
  }, [open, me.withdrawalWaived]);

  /** After "Terminer": the photos open in viewers, then the box that says how rare the best one is. */
  const reveal = useCallback((job: Job, res: OpenResult, show: boolean) => {
    bump(); reloadMe();
    const best = res.openings.reduce((a, o) => (o.tier.level > a.tier.level ? o : a), res.openings[0]);
    const slow = matchMedia("(prefers-reduced-motion: reduce)").matches ? 0 : 1;
    const viewers = () => {
      if (!show) return;
      res.openings.forEach((o, i) => setTimeout(() => view({
        file: fileOf(o.photo.number, o.photo.title, o.photo.kind), title: o.photo.title, url: o.photo.imageUrl, kind: o.photo.kind,
        number: o.photo.number, series: job.seriesTitle, tier: o.tier,
        note: o.isNew ? "Nouveau fichier" : creditedOr(o, (n) => `Doublon, +${n} éclats`, "Doublon"),
      }), i * 140 * slow));
    };
    const box = revealMsg(job, res, { again: () => install(job), folder: () => open({ k: "coll", slug: job.seriesSlug }) });
    const finale = () => setTimeout(() => {
      if (best.tier.level >= 3 && slow) setFlash((f) => f + 1);
      if (box) alert(box);
    }, (show ? res.openings.length * 140 * slow : 0) + 180);
    // The rarest photos are announced by a blue screen before anything else shows.
    if (best.tier.level >= 4) setBsod(() => () => { setBsod(null); viewers(); finale(); });
    else { viewers(); finale(); }
  }, [bump, reloadMe, view, install, open, alert]);

  // Escape closes the window in front when it is a dialog or a viewer, as the era did.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (bsod) { e.preventDefault(); bsod(); return; }
      if (e.key !== "Escape") return;
      if (start) { setStart(false); return; }
      if (top && ["msg", "view", "case", "sys", "readme", "eula"].includes(top.app.k)) close(top.id);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [bsod, start, top, close]);

  // The bin is full when some photos have spare copies (they become shards when it is emptied).
  useEffect(() => {
    api<{ collections: MyCollection[] }>("/api/me/collections")
      .then((r) => Promise.all(r.collections.map((c) => api<Collection>(`/api/series/${c.slug}/collection`).catch(() => null))))
      .then((cols) => setSpares(cols.reduce((n, c) => n + (c?.photos.reduce((m, p) => m + spareRegular(p.quantity, p.foils), 0) ?? 0), 0)))
      .catch(() => {});
  }, [version]);

  const os: Os = useMemo(() => ({ me, reloadMe, version, bump, open, close, install, view, alert }), [me, reloadMe, version, bump, open, close, install, view, alert]);

  if (off) return <div className="w98 w98-off" onClick={() => setOff(false)} role="button" tabIndex={0} onKeyDown={() => setOff(false)}><p>Vous pouvez maintenant éteindre votre ordinateur.</p><small>Cliquez pour redémarrer</small></div>;

  const icons: { id: string; label: string; icon: IconName; app: App }[] = [
    { id: "sys", label: "Poste de travail", icon: "computer", app: { k: "sys" } },
    { id: "cases", label: "Caisses", icon: "box", app: { k: "cases" } },
    { id: "coll", label: "Ma collection", icon: "folder", app: { k: "coll", slug: null } },
    { id: "notes", label: "Carnet.txt", icon: "notes", app: { k: "notes" } },
    { id: "trash", label: "Corbeille", icon: spares ? "trashFull" : "trash", app: { k: "trash" } },
    { id: "readme", label: "Lisez-moi.txt", icon: "doc", app: { k: "readme" } },
  ];

  return (
    <OsProvider value={os}>
      <div className="w98" onPointerDown={(e) => { if (e.target === e.currentTarget) setPicked(null); }}>
        <ul className="w98-desk" aria-label="Bureau" onPointerDown={(e) => { if (e.target === e.currentTarget) setPicked(null); }}>
          {icons.map((d) => (
            <li key={d.id}>
              <button type="button" className={`w98-deskicon${picked === d.id ? " is-picked" : ""}`}
                onClick={() => { if (quickOpen()) open(d.app); else setPicked(d.id); }}
                onDoubleClick={() => open(d.app)}
                onKeyDown={(e) => { if (e.key === "Enter") { e.preventDefault(); open(d.app); } }}>
                <Icon name={d.icon} size={32} />
                <span>{d.label}</span>
              </button>
            </li>
          ))}
        </ul>

        {wins.map((w) => (
          <AppWindow key={w.id} win={w} active={top?.id === w.id}
            onFocus={() => { if (top?.id !== w.id) focus(w.id); }}
            onClose={() => close(w.id)}
            onMin={() => patch(w.id, { min: true })}
            onMax={() => patch(w.id, { max: !w.max })}
            onMove={(x, y) => patch(w.id, { x, y })}
            onSize={(wd, h) => patch(w.id, { w: wd, h })}
            onWaived={(job) => { setMe({ ...me, withdrawalWaived: true }); close(w.id); open({ k: "setup", job }); }}
            onReveal={reveal}
          />
        ))}

        <Taskbar wins={wins} top={top} me={me} start={start} onStart={() => setStart((s) => !s)}
          onTask={(w) => (top?.id === w.id ? patch(w.id, { min: true }) : focus(w.id))}
          onAlert={() => open({ k: "sys", tab: "jeu" })} />
        {start && <StartMenu me={me} onOpen={open} onOff={() => { setStart(false); setOff(true); }} onClose={() => setStart(false)} />}
        {flash > 0 && <div key={flash} className="w98-flash" aria-hidden="true" />}
        {bsod && <BlueScreen onGo={bsod} />}
      </div>
    </OsProvider>
  );
}

/* ---------- One window, filled with its application ---------- */

type AppWinProps = {
  win: Win; active: boolean; onFocus: () => void; onClose: () => void; onMin: () => void; onMax: () => void;
  onMove: (x: number, y: number) => void; onSize: (w: number, h: number) => void;
  onWaived: (job: Job) => void; onReveal: (job: Job, res: OpenResult, show: boolean) => void;
};

function AppWindow({ win, onWaived, onReveal, ...chrome }: AppWinProps) {
  const a = win.app;
  const common = { win, ...chrome };
  switch (a.k) {
    case "cases": return <Window {...common} title="C:\Caisses" icon="box"><Cases /></Window>;
    case "case": return <CaseProps key={a.slug} slug={a.slug} common={common} />;
    case "coll": return <Coll slug={a.slug} common={common} />;
    case "notes": return <Window {...common} title="Carnet.txt - Bloc-notes" icon="notes"><Notes /></Window>;
    case "trash": return <Window {...common} title="Corbeille" icon="trash"><Trash /></Window>;
    case "sys": return <Window {...common} title="Propriétés système" icon="computer" resizable={false}><Sys tab={a.tab} onClose={chrome.onClose} /></Window>;
    case "readme": return <Window {...common} title="Lisez-moi.txt - Bloc-notes" icon="doc"><Readme /></Window>;
    case "eula": return <Window {...common} title="Contrat de licence" icon="doc" resizable={false} dialog><Eula job={a.job} onOk={() => onWaived(a.job)} onCancel={chrome.onClose} /></Window>;
    case "setup": return <Window {...common} title={`Installation de ${a.job.caseName}`} icon="box" resizable={false} dialog><Setup job={a.job} onClose={chrome.onClose} onDone={(res, show) => { chrome.onClose(); onReveal(a.job, res, show); }} /></Window>;
    case "view": return <Window {...common} title={`${a.shot.file} - Aperçu des images`} icon="image"><Viewer shot={a.shot} /></Window>;
    case "msg": return (
      <Window {...common} title={a.msg.title} icon={a.msg.icon} resizable={false} dialog tone={a.msg.tone} loud={a.msg.loud}>
        <MsgBox msg={a.msg} onClose={chrome.onClose} />
      </Window>
    );
  }
}

function MsgBox({ msg, onClose }: { msg: Msg; onClose: () => void }) {
  const first = useRef<HTMLButtonElement>(null);
  useEffect(() => { first.current?.focus(); }, []);
  return (
    <div className="w98-msg">
      <div className="w98-msg-body">
        <Icon name={msg.icon} size={32} />
        <div className="w98-msg-text">{msg.text}</div>
      </div>
      <div className="w98-msg-btns">
        {msg.buttons.map((b, i) => (
          <button key={b.label} ref={i === 0 ? first : undefined} type="button" className={`w98-btn${b.primary || i === 0 ? " is-default" : ""}`} onClick={() => { onClose(); b.act?.(); }}>{b.label}</button>
        ))}
      </div>
    </div>
  );
}

/* ---------- Taskbar and Start menu ---------- */

const TASK_LABEL = (w: Win) => {
  const a = w.app;
  switch (a.k) {
    case "cases": return "Caisses";
    case "case": return "Propriétés";
    case "coll": return "Ma collection";
    case "notes": return "Carnet.txt";
    case "trash": return "Corbeille";
    case "sys": return "Propriétés système";
    case "readme": return "Lisez-moi.txt";
    case "eula": return "Contrat de licence";
    case "setup": return "Installation";
    case "view": return a.shot.file;
    case "msg": return a.msg.title;
  }
};

function Taskbar({ wins, top, me, start, onStart, onTask, onAlert }: { wins: Win[]; top: Win | null; me: Profile; start: boolean; onStart: () => void; onTask: (w: Win) => void; onAlert: () => void }) {
  const [now, setNow] = useState<Date | null>(null);
  useEffect(() => {
    const tick = () => setNow(new Date());
    queueMicrotask(tick);
    const t = setInterval(tick, 15_000);
    return () => clearInterval(t);
  }, []);
  return (
    <footer className="w98-taskbar">
      <button type="button" className={`w98-start${start ? " is-down" : ""}`} aria-expanded={start} aria-haspopup="menu" onClick={onStart}>
        <Icon name="logo" size={16} /><b>Démarrer</b>
      </button>
      <span className="w98-sep" aria-hidden="true" />
      <nav className="w98-tasks" aria-label="Fenêtres ouvertes">
        {[...wins].sort((a, b) => (a.id < b.id ? -1 : 1)).map((w) => (
          <button key={w.id} type="button" className={`w98-task${top?.id === w.id ? " is-down" : ""}`} onClick={() => onTask(w)} title={TASK_LABEL(w)}>
            <Icon name={TITLE_ICON[w.app.k]} size={16} /><span>{TASK_LABEL(w)}</span>
          </button>
        ))}
      </nav>
      <div className="w98-tray">
        {me.spendAlert && (
          <button type="button" className="w98-tray-alert" onClick={onAlert} title={me.spendAlert === "LIMIT_REACHED" ? "Plafond de la semaine atteint" : `Dépenses de la semaine : ${eur(me.weeklySpentCents)}`} aria-label="Alerte dépenses">
            <Icon name="warn" size={16} />
          </button>
        )}
        <span className="w98-tray-age" title="Réservé aux personnes majeures">18+</span>
        <span className="w98-tray-shards" title={`${me.stats.shards} éclats`}>◆ {me.stats.shards}</span>
        <time>{now ? now.toLocaleTimeString("fr-FR", { hour: "2-digit", minute: "2-digit" }) : "--:--"}</time>
      </div>
    </footer>
  );
}

function StartMenu({ me, onOpen, onOff, onClose }: { me: Profile; onOpen: (a: App) => void; onOff: () => void; onClose: () => void }) {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    ref.current?.querySelector<HTMLElement>("button, a")?.focus();
    const out = (e: PointerEvent) => { const t = e.target as HTMLElement; if (!ref.current?.contains(t) && !t.closest(".w98-start")) onClose(); };
    document.addEventListener("pointerdown", out);
    return () => document.removeEventListener("pointerdown", out);
  }, [onClose]);
  const item = (icon: IconName, label: string, app: App) => (
    <li><button type="button" role="menuitem" onClick={() => onOpen(app)}><Icon name={icon} size={24} /><span>{label}</span></button></li>
  );
  return (
    <div className="w98-startmenu" ref={ref} role="menu" aria-label="Démarrer">
      <div className="w98-startbanner" aria-hidden="true"><b>OnlyCase</b><span>98</span></div>
      <ul>
        {item("box", "Caisses", { k: "cases" })}
        {item("folder", "Ma collection", { k: "coll", slug: null })}
        {item("notes", "Carnet", { k: "notes" })}
        {item("trash", "Corbeille", { k: "trash" })}
        {item("computer", "Poste de travail", { k: "sys" })}
        <li className="sep" role="separator" />
        <li><Link role="menuitem" href="/legal/jeu-responsable"><Icon name="warn" size={24} /><span>Jeu responsable et probabilités</span></Link></li>
        <li><Link role="menuitem" href="/legal/cgv"><Icon name="doc" size={24} /><span>Conditions de vente</span></Link></li>
        <li><Link role="menuitem" href="/"><Icon name="info" size={24} /><span>Revenir à l&apos;app actuelle</span></Link></li>
        <li className="sep" role="separator" />
        <li><button type="button" role="menuitem" onClick={onOff}><Icon name="computer" size={24} /><span>Arrêter @{me.username}…</span></button></li>
      </ul>
    </div>
  );
}

/* ---------- Before the session: boot and logon ---------- */

function BootLogo() {
  return (
    <div className="w98-bootlogo">
      <Icon name="logo" size={96} />
      <p><b>OnlyCase</b><span>98</span></p>
      <div className="w98-bootbar" aria-hidden="true"><i /></div>
    </div>
  );
}

function Logon({ onIn }: { onIn: () => void }) {
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const enter = async () => {
    setBusy(true);
    try { await api("/api/auth/dev-bypass", { method: "POST", headers: { "Content-Type": "application/json" }, body: "{}" }); onIn(); }
    catch (e) { setErr((e as Error).message); setBusy(false); }
  };
  return (
    <div className="w98-logon">
      <section className="w98-win is-active is-dialog w98-logon-box" role="dialog" aria-labelledby="w98-logon-t">
        <header className="w98-title"><Icon name="key" size={16} /><h2 id="w98-logon-t">Ouverture de session OnlyCase</h2></header>
        <div className="w98-body">
          <form className="w98-logon-form" onSubmit={(e) => { e.preventDefault(); void enter(); }}>
            <Icon name="key" size={48} />
            <div>
              <p>Entrez sur le bureau. Réservé aux personnes majeures (18+).</p>
              <label><span>Nom d&apos;utilisateur :</span><input className="w98-field" value="compte de test local" readOnly /></label>
              <label><span>Mot de passe :</span><input className="w98-field" type="password" value="" readOnly placeholder="" /></label>
              {err && <p className="w98-err">{err}</p>}
            </div>
            <div className="w98-logon-btns">
              <button type="submit" className="w98-btn is-default" disabled={busy}>OK</button>
              <Link className="w98-btn" href="/">Annuler</Link>
              <Link className="w98-btn" href="/">Mon compte…</Link>
            </div>
          </form>
        </div>
      </section>
    </div>
  );
}
