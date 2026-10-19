/**
 * Demo data and reference values for the Rust `demo` crate, produced by the TypeScript code itself.
 * Run from the repository root: `npx tsx rust/tools/demo-golden.ts`. Writes:
 * - rust/crates/demo/src/data.json: DEMO_PHOTOS, DEMO_CREATORS, DEMO_PERKS and DEMO_FANS, embedded by the Rust crate;
 * - rust/crates/demo/tests/golden.json: tiersOf, caseSlug and drawConfigFor for every demo case, plus edge cases.
 */
import { writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { DEMO_PHOTOS } from "../../src/server/demo";
import { caseSlug, DEMO_CREATORS, DEMO_PERKS, drawConfigFor, tiersOf } from "../../src/server/demo-creators";
import { DEMO_FANS } from "../../src/server/demo-fans";

const out = (rel: string) => fileURLToPath(new URL(rel, import.meta.url));

writeFileSync(out("../crates/demo/src/data.json"), JSON.stringify({ photos: DEMO_PHOTOS, creators: DEMO_CREATORS, perks: DEMO_PERKS, fans: DEMO_FANS }, null, 1) + "\n");

const series = DEMO_CREATORS.flatMap((c) =>
  c.series.map((s) => ({
    slug: s.slug,
    tiers: tiersOf(s),
    cases: s.cases.map((k) => ({ name: k.name, slug: caseSlug(s.slug, k.name), drawConfig: drawConfigFor(s.tiers.length, k, s.steep) })),
  })),
);
const extra = [];
for (let n = 2; n <= 7; n++) {
  for (const spec of [{ name: "x", price: 199 }, { name: "x", price: 199, boost: 1.6 }, { name: "x", price: 199, boost: 0.6 }, { name: "x", price: 199, noPity: true }]) {
    for (const steep of [undefined, 0.3, 0.2]) {
      try {
        extra.push({ n, spec, steep: steep ?? null, drawConfig: drawConfigFor(n, spec, steep) });
      } catch (e) {
        extra.push({ n, spec, steep: steep ?? null, error: (e as Error).message.split("\n")[0] });
      }
    }
  }
}
const slugs = ["Standard", "Fond de tiroir", "Grand bain", "Version bêta", "Contrôle technique", "Sandwich offert"].map((name) => ({ series: "s", name, slug: caseSlug("s", name) }));
writeFileSync(out("../crates/demo/tests/golden.json"), JSON.stringify({ series, extra, slugs }) + "\n");
console.log(`wrote demo data (${DEMO_CREATORS.length} creators) and golden vectors (${series.length} series, ${extra.length} configs)`);
