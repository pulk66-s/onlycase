import { isStoredKey, readImage } from "./storage";
import { mayModerate } from "./super-admin";

const hue = (s: string) => [...s].reduce((a, c) => (a * 31 + c.charCodeAt(0)) % 360, 7);

type Viewer = Parameters<typeof mayModerate>[0] & { id: string };
type CoverSeries = { slug: string; coverKey: string | null; status: string; takenDownAt: Date | null; creator: { userId: string } };

/**
 * The image of a collection's cover, or of one of its drops (`key`, flag `caseCovers`), for a viewer already allowed to see
 * the collection. A suspended collection keeps its placeholder for everyone except its creator and moderators; one taken
 * down in an emergency (src/server/legal.ts), for everyone but the moderators. A drop's image follows the same rule.
 */
export async function coverResponse(series: CoverSeries, user: Viewer, key: string | null = series.coverKey) {
  const coverVisible = mayModerate(user) || (!series.takenDownAt && (series.status !== "SUSPENDED" || series.creator.userId === user.id));
  if (coverVisible && key && isStoredKey(key)) {
    return new Response(new Uint8Array(await readImage(key)), {
      headers: { "Content-Type": "image/webp", "Cache-Control": "private, max-age=300", "X-Content-Type-Options": "nosniff" },
    });
  }
  const h = hue(series.slug);
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 600 400"><defs><linearGradient id="g" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="hsl(${h} 70% 60%)"/><stop offset="1" stop-color="hsl(${(h + 70) % 360} 60% 28%)"/></linearGradient></defs><rect width="600" height="400" fill="url(#g)"/><circle cx="440" cy="130" r="70" fill="#fff" opacity=".25"/></svg>`;
  return new Response(svg, { headers: { "Content-Type": "image/svg+xml", "Cache-Control": "private, max-age=300" } });
}
