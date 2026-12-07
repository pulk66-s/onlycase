"use client";

import { useEffect, useState } from "react";
import { readUiVersion, resetUiVersion, saveUiVersion, UI_VERSIONS } from "@/lib/ui-version";

/** Full redesigns on the real data, one route each (src/app/[lang]/demo). */
const DEMOS = [
  { href: "/demo", name: "Le Labo", note: "Analog photo lab" },
  { href: "/demo/chan", name: "Le Board", note: "Imageboard" },
  { href: "/demo/forum", name: "Le Forum", note: "Link aggregator" },
  { href: "/demo/teletext", name: "Télétexte", note: "Ceefax, page 100" },
  { href: "/demo/gacha", name: "Gachapon", note: "Capsule machine" },
  { href: "/demo/encheres", name: "Salle des ventes", note: "Auction catalogue" },
  { href: "/demo/skyblog", name: "Skyblog", note: "2006 teen blog" },
  { href: "/demo/win98", name: "Bureau 98", note: "Desktop OS" },
  { href: "/demo/irc", name: "IRC", note: "Chat channels and bots" },
  { href: "/demo/videoclub", name: "Vidéoclub", note: "VHS rental store" },
  { href: "/demo/zine", name: "Fanzine", note: "Photocopied punk zine" },
];

/**
 * Floating switch between the design versions (src/lib/ui-version.ts), labelled as in development. Only moderators (and
 * development builds) get it, see ui-switcher-gate.tsx; for anyone else it renders nothing and drops a stale choice.
 */
export function UiSwitcher({ allowed }: { allowed: boolean }) {
  const [current, setCurrent] = useState<string | null>(null);
  const [open, setOpen] = useState(false);

  useEffect(() => {
    if (!allowed) { resetUiVersion(); return; }
    queueMicrotask(() => setCurrent(readUiVersion()));
  }, [allowed]);
  // Alt+U cycles through the versions without opening the menu.
  useEffect(() => {
    if (!allowed) return;
    const onKey = (e: KeyboardEvent) => {
      if (!e.altKey || e.code !== "KeyU") return;
      const i = UI_VERSIONS.findIndex((u) => u.id === readUiVersion());
      const next = UI_VERSIONS[(i + 1) % UI_VERSIONS.length].id;
      saveUiVersion(next); setCurrent(next);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [allowed]);
  if (!allowed || !current) return null;

  const pick = (id: string) => { saveUiVersion(id); setCurrent(id); setOpen(false); };
  const label = UI_VERSIONS.find((u) => u.id === current)?.name ?? current;

  return (
    <div className="ui-switch">
      {open && (
        <ul className="ui-switch-menu" role="menu">
          <li className="ui-switch-warn" role="presentation">
            <b>En développement</b>
            Designs expérimentaux, non définitifs. L&apos;interface actuelle (V1) reste celle par défaut.
          </li>
          {UI_VERSIONS.map((u) => (
            <li key={u.id}>
              <button type="button" role="menuitemradio" aria-checked={u.id === current} className={u.id === current ? "on" : ""} onClick={() => pick(u.id)}>
                <b>{u.name}</b><small>{u.note}</small>
              </button>
            </li>
          ))}
          {DEMOS.map((d) => (
            <li key={d.href}><a className="ui-switch-demo" href={d.href}><b>Démo · {d.name}</b><small>{d.note} ({d.href})</small></a></li>
          ))}
        </ul>
      )}
      <button type="button" className="ui-switch-btn" aria-expanded={open} title="Comparateur de design, en développement (Alt+U)" onClick={() => setOpen((o) => !o)}>
        DEV · {label}
      </button>
    </div>
  );
}
