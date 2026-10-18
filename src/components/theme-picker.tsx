"use client";

import { useEffect, useState, type CSSProperties, type KeyboardEvent, type PointerEvent } from "react";
import { useT } from "@/i18n/provider";
import { hexToHsl, hslToHex, PRESETS, randomPreset, readTheme, saveTheme, type Theme, type ThemeMode } from "@/lib/theme";

const FALLBACK: Theme = { a: "#00aff0", b: "#0068b3", mode: "system", preset: "classic" };
const MODES: [ThemeMode, string][] = [["light", "Light"], ["dark", "Dark"], ["system", "System"]];
/** Saturation of the colours picked on the wheel: vivid enough to read as an accent, never neon. */
const WHEEL_S = 82;

/** Profile section: light / dark mode, colour presets and a hue wheel for each colour of the combo. Applies live. */
export function AppearanceSection() {
  const t = useT();
  const [theme, setTheme] = useState<Theme | null>(null);
  const [slot, setSlot] = useState<"a" | "b">("a");
  useEffect(() => { queueMicrotask(() => setTheme(readTheme() ?? FALLBACK)); }, []);
  if (!theme) return null;

  const update = (patch: Partial<Theme>) => { const next = { ...theme, ...patch }; setTheme(next); saveTheme(next); };
  const [h, , l] = hexToHsl(theme[slot]);
  const pick = (hue: number, light = l) => update({ [slot]: hslToHex(hue, WHEEL_S, light), preset: undefined });

  const onWheel = (e: PointerEvent<HTMLDivElement>) => {
    if (e.type === "pointermove" && !e.buttons) return;
    if (e.type === "pointerdown") e.currentTarget.setPointerCapture(e.pointerId);
    const r = e.currentTarget.getBoundingClientRect();
    const deg = (Math.atan2(e.clientX - r.left - r.width / 2, r.top + r.height / 2 - e.clientY) * 180) / Math.PI;
    pick(Math.round((deg + 360) % 360));
  };
  const onWheelKey = (e: KeyboardEvent<HTMLDivElement>) => {
    const step = { ArrowRight: 5, ArrowUp: 5, ArrowLeft: -5, ArrowDown: -5 }[e.key];
    if (step) { e.preventDefault(); pick((h + step + 360) % 360); }
  };
  const surprise = () => {
    const others = PRESETS.filter((p) => p.id !== theme.preset);
    const p = randomPreset(others);
    update({ a: p.a, b: p.b, preset: p.id });
  };

  return (
    <section className="section appearance">
      <h2>{t("Appearance")}</h2>
      <p className="sub">{t("Pick your colours: the whole app follows. Only you see them, on this device.")}</p>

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
    </section>
  );
}
