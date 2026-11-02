/** Screens of the Vidéoclub demo, kept in the URL hash so the browser's back button works. */
export type Route = { v: "store" } | { v: "box"; slug: string } | { v: "shelf"; slug: string | null } | { v: "card" };

export function parseRoute(hash: string): Route {
  const [a, b] = hash.replace(/^#\/?/, "").split("/");
  if (a === "k7" && b) return { v: "box", slug: decodeURIComponent(b) };
  if (a === "etagere") return { v: "shelf", slug: b ? decodeURIComponent(b) : null };
  if (a === "carte") return { v: "card" };
  return { v: "store" };
}

export function hrefOf(r: Route) {
  if (r.v === "box") return `#/k7/${encodeURIComponent(r.slug)}`;
  if (r.v === "shelf") return r.slug ? `#/etagere/${encodeURIComponent(r.slug)}` : "#/etagere";
  if (r.v === "card") return "#/carte";
  return "#/rayons";
}

/** One trip to the VCR: a rental (1 or a box set of 10) or a free one paid with shards. */
export type Job = { id: string; kind: "open" | "craft"; slug: string; quantity: 1 | 10; seriesSlug: string; seriesTitle: string; caseName: string };

/** Seed bots carry a "[Bot] " prefix that has no place on a tape box. */
export const clean = (name: string) => name.replace(/^\[Bot\]\s*/, "");
/** "Tour de France des fromages — Standard" → the edition only ("Standard"), shown as the box's version line. */
export const edition = (caseName: string) => caseName.split(/\s+[—–-]\s+/).slice(1).join(" ") || "Standard";

/** Stable 32-bit hash: picks a box design per case and a member number per account. */
export function hash(s: string) {
  let h = 2166136261;
  for (let i = 0; i < s.length; i++) h = Math.imul(h ^ s.charCodeAt(i), 16777619);
  return h >>> 0;
}

/** Spine designs of the era: background, ink, accent stripe. */
export const SPINES = [
  { bg: "#111014", ink: "#f4efe6", band: "#e8202a" },
  { bg: "#f2d21b", ink: "#141217", band: "#141217" },
  { bg: "#e8202a", ink: "#fff6e8", band: "#111014" },
  { bg: "#f4efe6", ink: "#111014", band: "#1f4fd8" },
  { bg: "#1f4fd8", ink: "#fff6e8", band: "#f2d21b" },
  { bg: "#0d6b4f", ink: "#f4efe6", band: "#f2a51b" },
  { bg: "#2a1b3d", ink: "#ffd8f0", band: "#ff2d95" },
  { bg: "#c7c2b8", ink: "#141217", band: "#e8202a" },
];

/** Thirteen-bar-ish barcode drawn from a number, for boxes and the member card. */
export function bars(seed: number, count = 34) {
  const out: number[] = [];
  let x = seed || 1;
  for (let i = 0; i < count; i++) { x = (Math.imul(x, 1103515245) + 12345) >>> 0; out.push(1 + ((x >>> 16) % 3)); }
  return out;
}

/** VCR tape counter: seconds → "0:01:07". */
export const counter = (s: number) => {
  const t = Math.max(0, Math.floor(s));
  return `${Math.floor(t / 3600)}:${String(Math.floor(t / 60) % 60).padStart(2, "0")}:${String(t % 60).padStart(2, "0")}`;
};

export const rental = new Intl.DateTimeFormat("fr-FR", { day: "2-digit", month: "short", year: "2-digit" });
