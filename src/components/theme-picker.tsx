"use client";

import { useEffect, useRef, useState, type CSSProperties, type KeyboardEvent as ReactKeyboardEvent, type PointerEvent } from "react";
import { useT } from "@/i18n/provider";
import { hexToHsl, hslToHex, PRESETS, randomPreset, readTheme, saveTheme, THEME_EVENT, type Theme, type ThemeMode } from "@/lib/theme";

const FALLBACK: Theme = { a: "#00aff0", b: "#0068b3", mode: "system", preset: "classic" };
const MODES: [ThemeMode, string][] = [["light", "Light"], ["dark", "Dark"], ["system", "System"]];
/** Saturation of the colours picked on the wheel: vivid enough to read as an accent, never neon. */
const WHEEL_S = 82;
const GEAR = "M12 15a3 3 0 1 0 0-6 3 3 0 0 0 0 6zM19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 1 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 0 1-4 0v-.09A1.65 1.65 0 0 0 9 19.4a1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 1 1-2.83-2.83l.06-.06A1.65 1.65 0 0 0 4.68 15a1.65 1.65 0 0 0-1.51-1H3a2 2 0 0 1 0-4h.09A1.65 1.65 0 0 0 4.6 9a1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 1 1 2.83-2.83l.06.06A1.65 1.65 0 0 0 9 4.68a1.65 1.65 0 0 0 1-1.51V3a2 2 0 0 1 4 0v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 1 1 2.83 2.83l-.06.06A1.65 1.65 0 0 0 19.4 9a1.65 1.65 0 0 0 1.51 1H21a2 2 0 0 1 0 4h-.09a1.65 1.65 0 0 0-1.51 1z";

/** Current theme, kept in step with changes made from the other picker on the page (gear menu or profile section). */
function useTheme() {
  const [theme, setTheme] = useState<Theme | null>(null);
  useEffect(() => {
    const sync = () => setTheme(readTheme() ?? FALLBACK);
    queueMicrotask(sync);
    window.addEventListener(THEME_EVENT, sync);
    return () => window.removeEventListener(THEME_EVENT, sync);
  }, []);
  return theme;
}

/** Light / dark mode, colour presets and a hue wheel for each colour of the combo. Applies live. */
function ThemeControls() {
  const t = useT();
  const theme = useTheme();
  const [slot, setSlot] = useState<"a" | "b">("a");
  if (!theme) return null;

  const update = (patch: Partial<Theme>) => saveTheme({ ...theme, ...patch });
  const [h, , l] = hexToHsl(theme[slot]);
  const pick = (hue: number, light = l) => update({ [slot]: hslToHex(hue, WHEEL_S, light), preset: undefined });

  const onWheel = (e: PointerEvent<HTMLDivElement>) => {
    if (e.type === "pointermove" && !e.buttons) return;
    if (e.type === "pointerdown") e.currentTarget.setPointerCapture(e.pointerId);
    const r = e.currentTarget.getBoundingClientRect();
    const deg = (Math.atan2(e.clientX - r.left - r.width / 2, r.top + r.height / 2 - e.clientY) * 180) / Math.PI;
    pick(Math.round((deg + 360) % 360));
  };
  const onWheelKey = (e: ReactKeyboardEvent<HTMLDivElement>) => {
    const step = { ArrowRight: 5, ArrowUp: 5, ArrowLeft: -5, ArrowDown: -5 }[e.key];
    if (step) { e.preventDefault(); pick((h + step + 360) % 360); }
  };
  const surprise = () => {
    const p = randomPreset(PRESETS.filter((x) => x.id !== theme.preset));
    update({ a: p.a, b: p.b, preset: p.id });
  };

  return (
    <>
      <div className="seg" role="radiogroup" aria-label={t("Display mode")}>
        {MODES.map(([m, label]) => (
          <button key={m} type="button" role="radio" aria-checked={theme.mode === m} className={theme.mode === m ? "on" : ""} onClick={() => update({ mode: m })}>{t(label)}</button>
        ))}
      </div>

      <div className="swatches">
        {PRESETS.map((p) => (
          <button key={p.id} type="button" className="swatch" aria-pressed={theme.preset === p.id} onClick={() => update({ a: p.a, b: p.b, preset: p.id })}
            style={{ "--sa": p.a, "--sb": p.b } as CSSProperties}>
            <i /><span>{t(p.name)}</span>
          </button>
        ))}
      </div>

      <div className="wheel-row">
        <div className="wheel" role="slider" tabIndex={0} aria-label={t("Hue")} aria-valuemin={0} aria-valuemax={359} aria-valuenow={h}
          onPointerDown={onWheel} onPointerMove={onWheel} onKeyDown={onWheelKey}>
          <i className="wheel-dot" style={{ "--h": `${h}deg`, background: theme[slot] } as CSSProperties} />
          <span className="wheel-core" style={{ background: `linear-gradient(135deg, ${theme.a}, ${theme.b})` }} />
        </div>
        <div className="wheel-side">
          <div className="seg" role="radiogroup" aria-label={t("Colour to edit")}>
            {(["a", "b"] as const).map((s) => (
              <button key={s} type="button" role="radio" aria-checked={slot === s} className={slot === s ? "on" : ""} onClick={() => setSlot(s)}>
                <i className="seg-dot" style={{ background: theme[s] }} />{s === "a" ? t("Main") : t("Secondary")}
              </button>
            ))}
          </div>
          <label className="wheel-light">{t("Lightness")}
            <input type="range" min={25} max={70} value={l} onChange={(e) => pick(h, Number(e.target.value))} />
          </label>
          <button type="button" className="btn btn-outline" onClick={surprise}>🎲 {t("Surprise me")}</button>
        </div>
      </div>
    </>
  );
}

/** Profile section with the theme controls. */
export function AppearanceSection() {
  const t = useT();
  return (
    <section className="section appearance">
      <h2>{t("Appearance")}</h2>
      <p className="sub">{t("Pick your colours: the whole app follows. Only you see them, on this device.")}</p>
      <ThemeControls />
    </section>
  );
}

/** Gear chip of the top bar: opens the theme controls in a panel. */
export function ThemeMenu() {
  const t = useT();
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    const close = (e: MouseEvent | KeyboardEvent) => {
      if (e instanceof KeyboardEvent ? e.key === "Escape" : !ref.current?.contains(e.target as Node)) setOpen(false);
    };
    document.addEventListener("mousedown", close);
    document.addEventListener("keydown", close);
    return () => { document.removeEventListener("mousedown", close); document.removeEventListener("keydown", close); };
  }, [open]);

  return (
    <div className="theme-wrap" ref={ref}>
      <button type="button" className={`chip theme-chip${open ? " on" : ""}`} aria-haspopup="dialog" aria-expanded={open} onClick={() => setOpen((o) => !o)}
        title={t("Appearance")} aria-label={t("Appearance")}>
        <svg className="i" viewBox="0 0 24 24"><path d={GEAR} /></svg>
      </button>
      {open && (
        <div className="theme-menu" role="dialog" aria-label={t("Appearance")}>
          <b>{t("Appearance")}</b>
          <ThemeControls />
        </div>
      )}
    </div>
  );
}
