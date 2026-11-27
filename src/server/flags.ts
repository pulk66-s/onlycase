import { FLAG_KEYS, FLAGS, type FlagKey, type FlagState } from "@/lib/flags";
import { prisma, type Tx } from "./db";
import { AppError } from "./errors";
import { log } from "./moderation";

/** Flags are re-read from the database at most every few seconds, so a switch reaches every instance almost instantly. */
const TTL_MS = 3_000;
let cache: { at: number; state: FlagState } | null = null;

/** `db`: the transaction to read through when called inside one (keeps a second pool connection out of a held transaction). */
export async function getFlags(db: Pick<Tx, "featureFlag"> = prisma): Promise<FlagState> {
  if (cache && Date.now() - cache.at < TTL_MS) return cache.state;
  const rows = await db.featureFlag.findMany();
  const state = Object.fromEntries(FLAG_KEYS.map((k) => [k, FLAGS[k].default])) as FlagState;
  for (const r of rows) if (r.key in state) state[r.key as FlagKey] = r.enabled;
  cache = { at: Date.now(), state };
  return state;
}

/** Tests: forget the cached state (the table is emptied between tests). */
export const resetFlagCache = () => { cache = null; };

export async function isEnabled(key: FlagKey) {
  return (await getFlags())[key];
}

/** Guard for a server entry point: refuses the request while the feature is switched off. */
export async function requireFlag(key: FlagKey) {
  if (!(await isEnabled(key))) throw new AppError("FEATURE_DISABLED", "This feature is temporarily unavailable.");
}

/** Refuses a member whose age isn't verified, unless the `ageVerification` flag is off (no verification provider yet). */
export async function assertAgeVerified(ageVerifiedAt: Date | null, message?: string) {
  if (!ageVerifiedAt && (await isEnabled("ageVerification"))) throw new AppError("AGE_NOT_VERIFIED", message);
}

/** Switches a flag (admin only, journaled). Takes effect immediately on this instance, within seconds on the others. */
export async function setFlag(adminId: string, key: FlagKey, enabled: boolean) {
  await prisma.$transaction(async (tx) => {
    const before = (await tx.featureFlag.findUnique({ where: { key } }))?.enabled ?? FLAGS[key].default;
    await tx.featureFlag.upsert({ where: { key }, create: { key, enabled }, update: { enabled } });
    if (before !== enabled) await log(tx, adminId, "TOGGLE_FLAG", "flag", key, FLAGS[key].label, enabled ? "on" : "off");
  });
  cache = null;
}

/** Admin listing: every flag with its description and current state. */
export async function listFlags() {
  const state = await getFlags();
  return FLAG_KEYS.map((key) => ({ key, label: FLAGS[key].label, description: FLAGS[key].description, enabled: state[key], default: FLAGS[key].default }));
}
