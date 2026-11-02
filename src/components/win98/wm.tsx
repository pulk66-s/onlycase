"use client";

import { createContext, useContext, useEffect, useRef, useState, type ReactNode } from "react";
import type { Profile } from "../types";
import { Icon, type IconName } from "./icons";

/* ---------- What the desktop knows ---------- */

/** One trip through the installation wizard: a paid opening (1 or 10) or a free one crafted with shards. */
export type Job = { id: string; kind: "open" | "craft"; slug: string; quantity: 1 | 10; seriesSlug: string; seriesTitle: string; caseName: string; cost: string };
/** A photo shown in the image viewer. */
export type Shot = { file: string; title: string; url: string; kind: "image" | "video"; number: number; series: string; tier?: { label: string; color: string }; note?: string };
/** A message box: the icon sets its weight, from a plain notice to a celebration. */
export type Msg = { title: string; icon: IconName; text: ReactNode; buttons: { label: string; act?: () => void; primary?: boolean }[]; tone?: string; loud?: boolean };

export type App =
  | { k: "cases" }
  | { k: "case"; slug: string }
  | { k: "coll"; slug: string | null }
  | { k: "notes" }
  | { k: "trash" }
  | { k: "sys"; tab?: "gen" | "jeu" }
  | { k: "readme" }
  | { k: "eula"; job: Job }
  | { k: "setup"; job: Job }
  | { k: "view"; shot: Shot }
  | { k: "msg"; msg: Msg };

export type Win = { id: string; app: App; x: number; y: number; w: number; h: number | null; z: number; min: boolean; max: boolean };

export type Os = {
  me: Profile;
  reloadMe: () => void;
  /** Bumped after every installation, so windows reload what changed. */
  version: number;
  bump: () => void;
  open: (app: App) => void;
  close: (id: string) => void;
  install: (job: Omit<Job, "id">) => void;
  view: (shot: Shot) => void;
  alert: (msg: Msg) => void;
};

const OsContext = createContext<Os | null>(null);
export const OsProvider = OsContext.Provider;
export function useOs() {
  const os = useContext(OsContext);
  if (!os) throw new Error("useOs outside the desktop");
  return os;
}

/** Touch screens and narrow windows open things on a single tap; a mouse selects first and opens on double click. */
export const quickOpen = () => matchMedia("(pointer: coarse)").matches || innerWidth < 700;

/* ---------- File names ---------- */

const bare = (s: string) => s.normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase().replace(/[^a-z0-9]+/g, "_").replace(/^_|_$/g, "");
export const fileOf = (number: number, title: string, kind: "image" | "video") => `${String(number).padStart(2, "0")}_${bare(title)}.${kind === "video" ? "mp4" : "jpg"}`;
/** "Tour de France des fromages — Standard" → "Standard": the variant, the series being the folder. */
export const variantOf = (caseName: string) => caseName.split(/\s+[—–-]\s+/).slice(1).join(" ") || caseName;
export const cabOf = (series: string, caseName: string) => `${series} (${variantOf(caseName)}).cab`;
export const who = (name: string) => name.replace(/^\[Bot\]\s*/, "");

/* ---------- A window ---------- */

type WinProps = {
  win: Win; title: string; icon: IconName; active: boolean; resizable?: boolean; dialog?: boolean; noMax?: boolean;
  onFocus: () => void; onClose: () => void; onMin: () => void; onMax: () => void; onMove: (x: number, y: number) => void; onSize: (w: number, h: number) => void;
  tone?: string; loud?: boolean; children: ReactNode;
};

export function Window({ win, title, icon, active, resizable = true, dialog = false, noMax = false, onFocus, onClose, onMin, onMax, onMove, onSize, tone, loud, children }: WinProps) {
  const ref = useRef<HTMLElement>(null);

  const drag = (e: React.PointerEvent) => {
    if (win.max || e.button !== 0 || innerWidth < 700) return;
    const sx = e.clientX - win.x, sy = e.clientY - win.y;
    const el = e.currentTarget as HTMLElement;
    el.setPointerCapture(e.pointerId);
    const move = (m: PointerEvent) => onMove(Math.min(Math.max(m.clientX - sx, 40 - win.w), innerWidth - 60), Math.min(Math.max(m.clientY - sy, 0), innerHeight - 60));
    const up = () => { el.removeEventListener("pointermove", move); el.removeEventListener("pointerup", up); };
    el.addEventListener("pointermove", move);
    el.addEventListener("pointerup", up);
  };

  const resize = (e: React.PointerEvent) => {
    e.stopPropagation();
    const el = e.currentTarget as HTMLElement;
    const box = ref.current!.getBoundingClientRect();
    el.setPointerCapture(e.pointerId);
    const move = (m: PointerEvent) => onSize(Math.max(260, m.clientX - box.left + 4), Math.max(160, m.clientY - box.top + 4));
    const up = () => { el.removeEventListener("pointermove", move); el.removeEventListener("pointerup", up); };
    el.addEventListener("pointermove", move);
    el.addEventListener("pointerup", up);
  };

  return (
    <section
      ref={ref}
      className={`w98-win${active ? " is-active" : ""}${win.max ? " is-max" : ""}${dialog ? " is-dialog" : ""}${tone ? " is-toned" : ""}${loud ? " is-loud" : ""}`}
      style={{ left: win.x, top: win.y, width: win.w, height: win.h ?? undefined, zIndex: win.z, ...(tone ? { "--tone": tone } : {}) } as React.CSSProperties}
      role="dialog"
      aria-label={title}
      hidden={win.min}
      onPointerDownCapture={onFocus}
    >
      <header className="w98-title" onPointerDown={drag} onDoubleClick={() => { if (resizable && !noMax) onMax(); }}>
        <Icon name={icon} size={16} />
        <h2>{title}</h2>
        <div className="w98-tbtns" onPointerDown={(e) => e.stopPropagation()}>
          {!dialog && <button type="button" className="w98-tb tb-min" aria-label="Réduire" onClick={onMin} />}
          {!dialog && !noMax && <button type="button" className={`w98-tb ${win.max ? "tb-restore" : "tb-max"}`} aria-label={win.max ? "Restaurer" : "Agrandir"} onClick={onMax} />}
          <button type="button" className="w98-tb tb-close" aria-label="Fermer" onClick={onClose} />
        </div>
      </header>
      <div className="w98-body">{children}</div>
      {resizable && !win.max && <span className="w98-grip" aria-hidden="true" onPointerDown={resize} />}
    </section>
  );
}

/* ---------- Common controls ---------- */

export type MenuItem = { label: string; act?: () => void; checked?: boolean; disabled?: boolean } | "sep";

/** A menu bar: the first letter of each title is its access key, as in the era. */
export function MenuBar({ menus }: { menus: { label: string; items: MenuItem[] }[] }) {
  const [open, setOpen] = useState<number | null>(null);
  const bar = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (open === null) return;
    const out = (e: PointerEvent) => { if (!bar.current?.contains(e.target as Node)) setOpen(null); };
    const esc = (e: KeyboardEvent) => { if (e.key === "Escape") { e.stopPropagation(); setOpen(null); } };
    document.addEventListener("pointerdown", out);
    window.addEventListener("keydown", esc, true);
    return () => { document.removeEventListener("pointerdown", out); window.removeEventListener("keydown", esc, true); };
  }, [open]);
  return (
    <div className="w98-menubar" ref={bar} role="menubar">
      {menus.map((m, i) => (
        <div key={m.label} className="w98-menu-slot">
          <button type="button" role="menuitem" aria-haspopup="true" aria-expanded={open === i} className={open === i ? "on" : ""}
            onClick={() => setOpen(open === i ? null : i)} onPointerEnter={() => { if (open !== null) setOpen(i); }}>
            <u>{m.label[0]}</u>{m.label.slice(1)}
          </button>
          {open === i && (
            <ul className="w98-dropdown" role="menu">
              {m.items.map((it, j) => it === "sep" ? <li key={j} className="sep" role="separator" /> : (
                <li key={j}>
                  <button type="button" role={it.checked === undefined ? "menuitem" : "menuitemradio"} aria-checked={it.checked} disabled={it.disabled}
                    onClick={() => { setOpen(null); it.act?.(); }}>
                    <span className="mark">{it.checked ? "●" : ""}</span>{it.label}
                  </button>
                </li>
              ))}
            </ul>
          )}
        </div>
      ))}
    </div>
  );
}

/** A blocky progress bar: navy segments, as file copies used to show. */
export function Progress({ value, label }: { value: number; label?: string }) {
  return (
    <div className="w98-progress" role="progressbar" aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.round(value * 100)} aria-label={label}>
      <i style={{ width: `${Math.min(1, Math.max(0, value)) * 100}%` }} />
    </div>
  );
}

export function Tabs<T extends string>({ tabs, value, onChange }: { tabs: { id: T; label: string }[]; value: T; onChange: (t: T) => void }) {
  return (
    <div className="w98-tabs" role="tablist">
      {tabs.map((t) => (
        <button key={t.id} type="button" role="tab" aria-selected={t.id === value} className={t.id === value ? "on" : ""} onClick={() => onChange(t.id)}>{t.label}</button>
      ))}
    </div>
  );
}

/** Status bar along the bottom of a window, in sunken panes. */
export function Status({ cells }: { cells: ReactNode[] }) {
  return <div className="w98-status">{cells.map((c, i) => <span key={i}>{c}</span>)}</div>;
}
