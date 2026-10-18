/**
 * Member's colour theme: a two-colour combo (`a`, the accent, and `b`, the secondary used in gradients and the dark
 * case visuals; every other accent shade in globals.css derives from them) and a light / dark / system mode.
 * Kept in localStorage like the sound setting. A first visit draws a random combo from the presets marked `random`.
 */
export type ThemeMode = "light" | "dark" | "system";
export type Theme = { a: string; b: string; mode: ThemeMode; preset?: string };
export type Preset = { id: string; name: string; a: string; b: string; /** Can be drawn for a first visit. */ random: boolean };

export const THEME_KEY = "oc-theme";
/** Window event sent after a change, so every picker on the page shows the new theme. */
export const THEME_EVENT = "oc-theme-change";

/** The first three evoke well-known adult and dating brands, without their exact colours. */
export const PRESETS: Preset[] = [
  { id: "classic", name: "Classic", a: "#00aff0", b: "#0068b3", random: true },
  { id: "flame", name: "Flame", a: "#f5386f", b: "#ff7a3d", random: true },
  { id: "neon", name: "Neon orange", a: "#f28c0f", b: "#18181b", random: true },
  { id: "sky", name: "Sky", a: "#12a4ec", b: "#0b5fc4", random: true },
  { id: "indigo", name: "Indigo", a: "#4f46e5", b: "#3127a8", random: true },
  { id: "amethyst", name: "Amethyst", a: "#8b5cf6", b: "#db2777", random: true },
  { id: "sunset", name: "Sunset", a: "#f97316", b: "#be185d", random: true },
  { id: "ruby", name: "Ruby", a: "#e11d48", b: "#7f1d1d", random: true },
  { id: "coral", name: "Coral", a: "#f05d5e", b: "#9333ea", random: true },
  { id: "mint", name: "Mint", a: "#0f9f77", b: "#0e7490", random: true },
  { id: "forest", name: "Forest", a: "#16a34a", b: "#065f46", random: true },
  { id: "lagoon", name: "Lagoon", a: "#0891b2", b: "#4f46e5", random: true },
  { id: "midnight", name: "Midnight", a: "#6366f1", b: "#0f172a", random: true },
];

const HEX = /^#[0-9a-f]{6}$/i;

export function readTheme(): Theme | null {
  try {
    const t = JSON.parse(localStorage.getItem(THEME_KEY) ?? "null") as Theme | null;
    return t && HEX.test(t.a) && HEX.test(t.b) ? { ...t, mode: t.mode ?? "system" } : null;
  } catch { return null; }
}

/** Saves the theme and applies it to <html> right away (the boot script does the same on the next page load). */
export function saveTheme(t: Theme) {
  try { localStorage.setItem(THEME_KEY, JSON.stringify(t)); } catch { /* private mode: applied for this page only */ }
  applyTheme(t);
  window.dispatchEvent(new Event(THEME_EVENT));
}

export const randomPreset = (pool = PRESETS.filter((p) => p.random)) => pool[Math.floor(Math.random() * pool.length)];

/** sRGB relative luminance of a #rrggbb colour. */
function luminance(hex: string) {
  const c = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255).map((v) => (v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4));
  return 0.2126 * c[0] + 0.7152 * c[1] + 0.0722 * c[2];
}
/** Text colour on the accent: white down to a 2.5:1 contrast (the original #00aff0 buttons), dark on lighter accents. */
export const onAccent = (hex: string) => (1.05 / (luminance(hex) + 0.05) >= 2.5 ? "#ffffff" : "#15181e");

export function applyTheme(t: Theme) {
  const d = document.documentElement;
  d.style.setProperty("--accent", t.a);
  d.style.setProperty("--accent-b", t.b);
  d.style.setProperty("--on-accent", onAccent(t.a));
  d.dataset.theme = t.mode === "dark" || (t.mode === "system" && matchMedia("(prefers-color-scheme: dark)").matches) ? "dark" : "light";
  document.querySelector('meta[name="theme-color"]')?.setAttribute("content", t.a);
}

/** HSL (h in degrees, s and l in %) to #rrggbb, for the colour wheel. */
export function hslToHex(h: number, s: number, l: number) {
  const k = (n: number) => (n + h / 30) % 12, a = (s / 100) * Math.min(l / 100, 1 - l / 100);
  const f = (n: number) => Math.round(255 * (l / 100 - a * Math.max(-1, Math.min(k(n) - 3, 9 - k(n), 1)))).toString(16).padStart(2, "0");
  return `#${f(0)}${f(8)}${f(4)}`;
}

/** #rrggbb to [h, s, l], so the wheel can show where the current colour sits. */
export function hexToHsl(hex: string): [number, number, number] {
  const [r, g, b] = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255);
  const max = Math.max(r, g, b), min = Math.min(r, g, b), l = (max + min) / 2, d = max - min;
  if (d === 0) return [0, 0, Math.round(l * 100)];
  const s = d / (1 - Math.abs(2 * l - 1));
  const h = max === r ? ((g - b) / d) % 6 : max === g ? (b - r) / d + 2 : (r - g) / d + 4;
  return [Math.round((h * 60 + 360) % 360), Math.round(s * 100), Math.round(l * 100)];
}

/**
 * Inline script run in <head> before the first paint: applies the saved theme (or draws and saves a random combo on a
 * first visit), so the page never flashes in the wrong colours, and follows the system setting in "system" mode.
 * Plain ES5 that mirrors readTheme / applyTheme / onAccent.
 */
export function themeBootScript() {
  const pool = PRESETS.filter((p) => p.random).map(({ id, a, b }) => ({ id, a, b }));
  return `(function(P,K){var d=document.documentElement,q=matchMedia("(prefers-color-scheme: dark)");
function L(h){return [1,3,5].map(function(i){var v=parseInt(h.slice(i,i+2),16)/255;return v<=.04045?v/12.92:Math.pow((v+.055)/1.055,2.4)}).reduce(function(s,v,i){return s+v*[.2126,.7152,.0722][i]},0)}
function read(){try{var t=JSON.parse(localStorage.getItem(K)||"null");return t&&/^#[0-9a-f]{6}$/i.test(t.a)&&/^#[0-9a-f]{6}$/i.test(t.b)?t:null}catch(e){return null}}
function apply(t){var l=L(t.a);d.style.setProperty("--accent",t.a);d.style.setProperty("--accent-b",t.b);d.style.setProperty("--on-accent",1.05/(l+.05)>=2.5?"#ffffff":"#15181e");
var m=t.mode||"system";d.dataset.theme=m==="dark"||(m==="system"&&q.matches)?"dark":"light"}
var t=read();if(!t){var p=P[Math.floor(Math.random()*P.length)];t={a:p.a,b:p.b,mode:"system",preset:p.id};try{localStorage.setItem(K,JSON.stringify(t))}catch(e){}}
apply(t);q.addEventListener("change",function(){var s=read();if(s)apply(s)})})(${JSON.stringify(pool)},${JSON.stringify(THEME_KEY)})`;
}
