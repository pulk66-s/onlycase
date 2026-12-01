import "dotenv/config";
import { parseArgs } from "node:util";
import { loadKeyring } from "../src/lib/release-crypto";
import { prisma } from "../src/server/db";
import { rotateReleaseKeys } from "../src/server/model-releases";

const USAGE = `Usage (docs/MODEL_RELEASES.md, "Rotating the key"):
  npm run releases:rotate-key -- --list                              key ids configured, and how many releases each key wraps
  npm run releases:rotate-key -- --from <keyId> --to <keyId> --dry-run   checks every data key under <from> can be re-wrapped (writes nothing)
  npm run releases:rotate-key -- --from <keyId> --to <keyId>             re-wraps them under <to> (files untouched; safe to run again)
Both keys must be configured: the new one in MODEL_RELEASE_KEY, the old one in MODEL_RELEASE_KEYS_PREVIOUS.`;

/** Model release key rotation: re-wraps data keys only, never re-encrypts a file. Never prints key material. */
async function main() {
  const { values } = parseArgs({ options: { from: { type: "string" }, to: { type: "string" }, "dry-run": { type: "boolean" }, list: { type: "boolean" }, help: { type: "boolean" } } });
  if (values.help) return console.log(USAGE);
  const keys = loadKeyring();
  if (keys.problem) throw new Error(`${keys.problem}.\n${USAGE}`);
  if (keys.skipped.length) console.error(`MODEL_RELEASE_KEYS_PREVIOUS entry ${keys.skipped.join(", ")} ignored (malformed or weak key).`);
  if (values.list) {
    const counts = await prisma.modelRelease.groupBy({ by: ["keyId"], _count: { _all: true } });
    for (const k of keys.keys.keys()) console.log(`${k}${k === keys.current?.id ? " (current)" : ""}`);
    for (const c of counts) console.log(`  ${c.keyId}: ${c._count._all} release(s)${keys.keys.has(c.keyId) ? "" : " — key NOT configured"}`);
    return;
  }
  if (!values.from || !values.to) throw new Error(USAGE);
  const r = await rotateReleaseKeys({ from: values.from, to: values.to, dryRun: values["dry-run"] === true }, keys);
  console.log(`${r.dryRun ? "Dry run: would re-wrap" : "Re-wrapped"} ${r.rewrapped} of ${r.total} release(s) from ${r.from} to ${r.to}.`);
  if (r.failed.length) {
    console.error(`${r.failed.length} release(s) could not be unwrapped with ${r.from}: ${r.failed.join(", ")}`);
    process.exitCode = 1;
  }
}

main()
  .catch((e) => {
    console.error((e as Error).message);
    process.exitCode = 1;
  })
  .finally(() => prisma.$disconnect());
