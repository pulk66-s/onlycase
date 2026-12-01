/**
 * Exports the French dictionary (src/i18n/fr) as JSON for the Rust services, which translate error messages and emails
 * exactly like `translate()`. Run from the repository root: `npx tsx rust/tools/export-i18n.ts`.
 */
import { writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { fr } from "../../src/i18n/fr";

const out = fileURLToPath(new URL("../crates/platform/src/i18n/fr.json", import.meta.url));
writeFileSync(out, JSON.stringify(fr, null, 0) + "\n");
console.log(`wrote ${out}: ${Object.keys(fr).length} entries`);
