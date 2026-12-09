import "dotenv/config";
import { parseArgs } from "node:util";
import { prisma } from "../src/server/db";
import { revealIdentity } from "../src/server/identity-retention";

const USAGE = `Usage:
  npm run identity:reveal -- --user <pseudonymised user id> --reason "<requisition reference, case…>"
Prints the identity a closed account gave at sign-up (flag retainDeletedIdentity), decrypted with IDENTITY_RETENTION_KEY.
Every reading is journaled (IDENTITY_REVEAL, with the reason; never the decrypted data). See docs/RETENTION.md.`;

/** Reads back the identity kept for a closed account (src/server/identity-retention.ts). No web page does this. */
async function main() {
  const { values } = parseArgs({ options: { user: { type: "string" }, reason: { type: "string" }, help: { type: "boolean" } } });
  if (values.help) return console.log(USAGE);
  if (!values.user?.trim()) throw new Error(`--user is required.\n${USAGE}`);
  if (!values.reason?.trim()) throw new Error(`--reason is required: every reading is journaled with its reason.\n${USAGE}`);
  const { deletedAt, identity } = await revealIdentity({ userId: values.user.trim(), reason: values.reason });
  console.log(JSON.stringify({ userId: values.user.trim(), deletedAt: deletedAt.toISOString(), ...identity }, null, 2));
}

main()
  .catch((e) => {
    console.error((e as Error).message);
    process.exitCode = 1;
  })
  .finally(() => prisma.$disconnect());
