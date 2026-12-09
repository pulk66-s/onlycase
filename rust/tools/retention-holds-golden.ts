/**
 * Golden values for the legal holds of the Rust retention purge (`moderation::retention::with_holds`), computed by the
 * TypeScript code itself: for each rule, in order, its table and its full condition (`withHolds`), so both servers run the
 * same SQL. Run from the repository root: `npx tsx rust/tools/retention-holds-golden.ts`
 * (rewrites rust/crates/moderation/tests/retention_holds.json).
 */
import { writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { RULES, withHolds } from "../../src/server/retention";

const out = RULES.map((r) => ({ table: r.table, period: r.period, where: withHolds(r) }));
const file = fileURLToPath(new URL("../crates/moderation/tests/retention_holds.json", import.meta.url));
writeFileSync(file, `${JSON.stringify(out, null, 2)}\n`);
console.log(`wrote ${file}: ${out.length} rules`);
