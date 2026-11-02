/** Screens of the Gachapon demo, kept in the URL hash so the browser's back button works. */
export type Route = { v: "aisle" } | { v: "machine"; slug: string } | { v: "shelf"; slug: string | null } | { v: "ticket" };

export function parseRoute(hash: string): Route {
  const [a, b] = hash.replace(/^#\/?/, "").split("/");
  if (a === "machine" && b) return { v: "machine", slug: decodeURIComponent(b) };
  if (a === "vitrine") return { v: "shelf", slug: b ? decodeURIComponent(b) : null };
  if (a === "ticket") return { v: "ticket" };
  return { v: "aisle" };
}

export function hrefOf(r: Route) {
  if (r.v === "machine") return `#/machine/${encodeURIComponent(r.slug)}`;
  if (r.v === "shelf") return r.slug ? `#/vitrine/${encodeURIComponent(r.slug)}` : "#/vitrine";
  if (r.v === "ticket") return "#/ticket";
  return "#/allee";
}
