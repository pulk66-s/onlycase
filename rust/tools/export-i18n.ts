/**
 * Exports the language registry and the dictionaries of src/i18n as files the Rust services embed (see i18n-files.ts),
 * so they translate error messages and emails exactly like `translate()`. Run from the repository root:
 * `npx tsx rust/tools/export-i18n.ts` (a test fails while the committed files are stale).
 */
import { writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { i18nFiles } from "./i18n-files";

for (const [name, content] of Object.entries(i18nFiles())) {
  const out = fileURLToPath(new URL(`../crates/platform/src/i18n/${name}`, import.meta.url));
  writeFileSync(out, content);
  console.log(`wrote ${out}`);
}
