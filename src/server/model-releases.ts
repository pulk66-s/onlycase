import { randomUUID } from "node:crypto";
import { ATTESTATION_TEXT, ATTESTATION_VERSION, MAX_ALIAS, MAX_DEPICTED, MAX_RELEASE_BYTES, RELEASE_EXT, sniffRelease, type DepictedInput, type ReleaseMime } from "@/lib/model-releases";
import { decryptRelease, encryptRelease, loadKeyring, rewrapDataKey, type Keyring } from "@/lib/release-crypto";
import { translate } from "@/i18n/translate";
import { prisma, type Tx } from "./db";
import { AppError } from "./errors";
import { isEnabled, requireFlag } from "./flags";
import { log } from "./moderation";
import { deleteReleaseBlob, readReleaseBlob, saveReleaseBlob } from "./storage";
import { openUpload } from "./storage-quota";

/**
 * People depicted and model releases (flag `modelReleases`, docs/MODEL_RELEASES.md).
 *
 * While the flag is on, a creator lists who appears in a collection instead of ticking a single box: at every new
 * submission and with every photo added to a live collection. Each attestation is stamped with the date and the version
 * of the text accepted (kept word for word in ReleaseAttestationText). A signed release can be attached to each person:
 * it is encrypted at once (src/lib/release-crypto.ts) and only a moderator can open it, with a reason, journaled twice
 * (ReleaseAccessLog and the moderation journal).
 *
 * Retention (decided 2026-12-04, docs/MODEL_RELEASES.md): kept while any photo of the collection is still accessible on
 * OnlyCase (on sale or in members' collections), then 6 years (limitation period for offences). Nothing purges them yet:
 * no published photo is ever deleted for good. A future purge goes through `releasesDeletable` and skips legal holds.
 */

const MIN_REASON = 5;
const MAX_REASON = 300;

/** Stored key ids that no configured key matches: those releases can't be read until the key is configured again. */
export async function unknownStoredKeyIds(keys: Keyring): Promise<string[]> {
  const rows = await prisma.modelRelease.groupBy({ by: ["keyId"], orderBy: { keyId: "asc" } });
  return rows.map((r) => r.keyId).filter((id) => !keys.keys.has(id));
}

/**
 * Says what is wrong with the keyring, ids and positions only (never key material): a missing or bad current key, skipped
 * previous keys, and stored releases wrapped by a key that is not configured. Run at start-up and on the first load.
 */
export async function reportKeyring(keys: Keyring = loadKeyring()): Promise<string[]> {
  const lines: string[] = [];
  const unknown = await unknownStoredKeyIds(keys);
  // No key at all is the normal state while the feature is unused: only worth a line once it is on or releases exist.
  const unused = !keys.current && keys.keys.size === 0 && unknown.length === 0 && !(await isEnabled("modelReleases"));
  if (keys.problem && !(unused && keys.problem === "MODEL_RELEASE_KEY is not set")) lines.push(`${keys.problem}: release uploads are refused.`);
  if (keys.skipped.length) lines.push(`MODEL_RELEASE_KEYS_PREVIOUS entry ${keys.skipped.join(", ")} ignored (malformed or weak key).`);
  if (unknown.length) lines.push(`Releases wrapped by key id(s) ${unknown.join(", ")} can't be read: that key is in neither MODEL_RELEASE_KEY nor MODEL_RELEASE_KEYS_PREVIOUS.`);
  for (const l of lines) console.error(`[model-releases] ${l}`);
  return lines;
}

/** The keyring of the running server; checked (and any problem logged) on the first load. */
let reported = false;
async function keyring(): Promise<Keyring> {
  const k = loadKeyring();
  if (!reported) {
    reported = true;
    await reportKeyring(k).catch(() => {});
  }
  return k;
}

/** Validates a list of people depicted (zod has already checked the shape): an alias each, one "me" at most, all adults who consented. */
export function checkDepicted(input: DepictedInput[] | undefined): DepictedInput[] {
  if (!input || input.length === 0) throw new AppError("CONSENT_REQUIRED", "List the people depicted in these photos (at least one).");
  if (input.length > MAX_DEPICTED) throw new AppError("INVALID_INPUT", "At most {max} people depicted per collection.", { max: MAX_DEPICTED });
  const list = input.map((p) => ({ ...p, alias: p.alias.trim() }));
  if (list.some((p) => p.alias.length === 0 || p.alias.length > MAX_ALIAS)) {
    throw new AppError("INVALID_INPUT", "Each person depicted needs an alias or a name ({max} characters at most).", { max: MAX_ALIAS });
  }
  if (list.filter((p) => p.isCreator).length > 1) throw new AppError("INVALID_INPUT", "Only one person depicted can be you.");
  if (!list.every((p) => p.adult && p.consent)) throw new AppError("CONSENT_REQUIRED", "Certify that every person depicted is an adult and has consented.");
  return list;
}

/**
 * Hook for a future retention purge of releases (nothing calls it yet): a collection's releases are kept while any of its
 * photos is still accessible (LIVE, IN_REVIEW, ARCHIVED and SUSPENDED all keep them), then 6 years. A legal hold
 * (authority request) must always win.
 */
export async function releasesDeletable(seriesId: string): Promise<boolean> {
  const s = await prisma.series.findUnique({ where: { id: seriesId }, select: { status: true } });
  // TODO(legal holds): when the authority-requests branch lands, return false while a hold covers this collection.
  // TODO(retention): once photos of a published collection can be deleted for good, deletable 6 years after that date.
  return !s || s.status === "DRAFT";
}

/**
 * Records an attestation. Every listed person gets a new, never-modified DepictedAttestation row (who attested, when, which
 * text version, what was certified); DepictedPerson only mirrors the latest one. People are matched by id; the name of a
 * person with a release on file is frozen (a rename is refused: list a new person instead). People left out are removed,
 * except those with a release on file (kept as evidence); their attestation history always stays.
 */
export async function saveDepicted(tx: Tx, seriesId: string, list: DepictedInput[], attestedById: string, now = new Date()) {
  await tx.releaseAttestationText.upsert({
    where: { version: ATTESTATION_VERSION },
    create: { version: ATTESTATION_VERSION, textEn: ATTESTATION_TEXT, textFr: translate("fr", ATTESTATION_TEXT) },
    update: {},
  });
  const existing = new Map((await tx.depictedPerson.findMany({ where: { seriesId }, select: { id: true, alias: true, _count: { select: { releases: true } } } })).map((p) => [p.id, p]));
  const kept: string[] = [];
  for (const p of list) {
    const data = { alias: p.alias, isCreator: p.isCreator, adultAttested: p.adult, consentAttested: p.consent, attestedAt: now, attestationVersion: ATTESTATION_VERSION };
    const before = p.id && !kept.includes(p.id) ? existing.get(p.id) : undefined;
    let personId: string;
    if (before) {
      if (before._count.releases > 0 && before.alias !== p.alias) {
        throw new AppError("INVALID_INPUT", "A person whose release is on file keeps their name: list them under it, or add a new person.");
      }
      await tx.depictedPerson.update({ where: { id: before.id }, data });
      personId = before.id;
    } else {
      personId = (await tx.depictedPerson.create({ data: { seriesId, ...data } })).id;
    }
    kept.push(personId);
    await tx.depictedAttestation.create({ data: { seriesId, personId, attestedById, ...data } });
  }
  await tx.depictedPerson.deleteMany({ where: { seriesId, id: { notIn: kept }, releases: { none: {} } } });
}

async function ownedSeriesOf(userId: string, seriesId: string) {
  const creator = await prisma.creator.findUnique({ where: { userId } });
  if (!creator || !creator.active) throw new AppError("CREATOR_REQUIRED", "Enable your creator account to continue.");
  const series = await prisma.series.findFirst({ where: { id: seriesId, creatorId: creator.id } });
  if (!series) throw new AppError("NOT_FOUND");
  return series;
}

/** The creator updates who is depicted (and re-attests) outside a submission, e.g. to add someone before attaching their release. */
export async function attestDepicted(userId: string, seriesId: string, input: DepictedInput[] | undefined) {
  await requireFlag("modelReleases");
  const series = await ownedSeriesOf(userId, seriesId);
  if (series.status === "SUSPENDED") throw new AppError("SERIES_LOCKED", "This collection is suspended.");
  // What the moderator reviews must not change under them.
  if (series.status === "IN_REVIEW") throw new AppError("SERIES_LOCKED", "This collection is being reviewed: withdraw it from review to change it.");
  const list = checkDepicted(input);
  await prisma.$transaction((tx) => saveDepicted(tx, seriesId, list, userId));
}

/** The studio's view of a collection's people (no release content, only how many are on file). */
export async function depictedForStudio(seriesIds: string[]) {
  const rows = await prisma.depictedPerson.findMany({
    where: { seriesId: { in: seriesIds } },
    orderBy: [{ createdAt: "asc" }, { alias: "asc" }],
    include: { _count: { select: { releases: true } } },
  });
  const by = new Map<string, { id: string; alias: string; isCreator: boolean; attestedAt: Date; attestationVersion: string; releases: number }[]>();
  for (const r of rows) {
    const list = by.get(r.seriesId) ?? [];
    list.push({ id: r.id, alias: r.alias, isCreator: r.isCreator, attestedAt: r.attestedAt, attestationVersion: r.attestationVersion, releases: r._count.releases });
    by.set(r.seriesId, list);
  }
  return by;
}

/**
 * A creator attaches a signed release to one person of their collection. Refused while the flag is off, and cleanly (503
 * RELEASE_KEY_UNAVAILABLE) while no valid MODEL_RELEASE_KEY is configured. The file is sniffed (PDF, JPEG, PNG, 10 MB),
 * encrypted in memory and only the ciphertext reaches the disk.
 */
export async function uploadRelease(userId: string, seriesId: string, personId: string, file: Buffer) {
  await requireFlag("modelReleases");
  const keys = await keyring();
  if (!keys.current) throw new AppError("RELEASE_KEY_UNAVAILABLE", "Releases can't be stored right now (no encryption key is configured). Try again later.");
  await ownedSeriesOf(userId, seriesId);
  const person = await prisma.depictedPerson.findFirst({ where: { id: personId, seriesId } });
  if (!person) throw new AppError("NOT_FOUND");
  const mimeType = file.length > 0 && file.length <= MAX_RELEASE_BYTES ? sniffRelease(file) : null;
  if (!mimeType) throw new AppError("INVALID_IMAGE", "Upload the signed release as a PDF, JPEG or PNG file (10 MB maximum).");

  const quota = await openUpload(userId, "release", file.length);
  const id = randomUUID();
  const { blob, keyId, wrappedKey } = encryptRelease(file, { releaseId: id, seriesId, personId }, keys);
  const storageKey = await saveReleaseBlob(blob);
  try {
    if (quota) await quota.commit(blob.length);
    await prisma.modelRelease.create({ data: { id, depictedPersonId: personId, seriesId, storageKey, mimeType, sizeBytes: file.length, keyId, wrappedKey: new Uint8Array(wrappedKey), uploadedById: userId } });
  } catch (e) {
    await deleteReleaseBlob(storageKey);
    throw e;
  }
  return { id };
}

/** Moderators: the people a collection's creator listed, with their releases (metadata only) and how often each was opened. */
export async function listDepictedForModeration(seriesId: string) {
  const people = await prisma.depictedPerson.findMany({
    where: { seriesId },
    orderBy: [{ createdAt: "asc" }, { alias: "asc" }],
    include: { releases: { orderBy: [{ createdAt: "asc" }, { id: "asc" }], select: { id: true, mimeType: true, sizeBytes: true, createdAt: true } } },
  });
  const ids = people.flatMap((p) => p.releases.map((r) => r.id));
  const views = await prisma.releaseAccessLog.groupBy({ by: ["releaseId"], where: { releaseId: { in: ids } }, _count: { _all: true } });
  const viewsBy = new Map(views.map((v) => [v.releaseId, v._count._all]));
  return people.map((p) => ({
    id: p.id, alias: p.alias, isCreator: p.isCreator, adult: p.adultAttested, consent: p.consentAttested, attestedAt: p.attestedAt, attestationVersion: p.attestationVersion,
    releases: p.releases.map((r) => ({ ...r, views: viewsBy.get(r.id) ?? 0 })),
  }));
}

/**
 * A moderator opens a release: the reason is required, the access is written to ReleaseAccessLog and the moderation journal
 * before anything is read, then the file is decrypted in memory for this one response (never written in clear anywhere).
 * Every failure to read it (missing key, missing file, wrong key, tampering) gives the same RELEASE_UNREADABLE.
 */
export async function openRelease(adminId: string, releaseId: string, rawReason: string) {
  const reason = rawReason.trim();
  if (reason.length < MIN_REASON || reason.length > MAX_REASON) {
    throw new AppError("INVALID_INPUT", "Give a reason to open this release ({min} to {max} characters).", { min: MIN_REASON, max: MAX_REASON });
  }
  const release = await prisma.modelRelease.findUnique({ where: { id: releaseId }, include: { depictedPerson: { include: { series: { select: { title: true } } } } } });
  if (!release) throw new AppError("NOT_FOUND");
  await prisma.$transaction(async (tx) => {
    await tx.releaseAccessLog.create({ data: { releaseId, adminId, reason } });
    await log(tx, adminId, "VIEW_MODEL_RELEASE", "release", releaseId, `${release.depictedPerson.series.title} — ${release.depictedPerson.alias}`, reason);
  });
  let body: Buffer;
  try {
    // Only the sniffed types are ever served (a tampered mimeType must not turn the download into something else).
    if (!Object.hasOwn(RELEASE_EXT, release.mimeType)) throw new Error("type");
    const blob = await readReleaseBlob(release.storageKey);
    body = decryptRelease(blob, { releaseId, seriesId: release.seriesId, personId: release.depictedPersonId, keyId: release.keyId, wrappedKey: release.wrappedKey }, await keyring());
  } catch {
    throw new AppError("RELEASE_UNREADABLE", "This release can't be read.");
  }
  const mimeType = release.mimeType as ReleaseMime;
  return { body, mimeType, filename: `release-${releaseId}.${RELEASE_EXT[mimeType]}` };
}

/** Deletes the release files of a collection being deleted (the rows go with it, by cascade). */
export async function deleteReleaseFiles(storageKeys: string[]) {
  await Promise.all(storageKeys.map(deleteReleaseBlob));
}

export type RotationReport = { from: string; to: string; dryRun: boolean; total: number; rewrapped: number; failed: string[] };

/**
 * Key rotation: re-wraps the data key of every release wrapped by `from` under `to` (both must be in the keyring: `to` is
 * normally the new MODEL_RELEASE_KEY, `from` in MODEL_RELEASE_KEYS_PREVIOUS). Files are never touched. Idempotent: a release
 * already moved is no longer under `from`, so a second run finds nothing. Dry run: unwraps each data key to prove it can, writes nothing.
 */
export async function rotateReleaseKeys(opts: { from: string; to: string; dryRun: boolean }, keys: Keyring = loadKeyring()): Promise<RotationReport> {
  if (opts.from === opts.to) throw new Error("--from and --to name the same key");
  if (!keys.keys.has(opts.from)) throw new Error(`Key ${opts.from} is not configured (MODEL_RELEASE_KEY or MODEL_RELEASE_KEYS_PREVIOUS)`);
  if (!keys.keys.has(opts.to)) throw new Error(`Key ${opts.to} is not configured (MODEL_RELEASE_KEY or MODEL_RELEASE_KEYS_PREVIOUS)`);
  const rows = await prisma.modelRelease.findMany({ where: { keyId: opts.from }, select: { id: true, seriesId: true, depictedPersonId: true, keyId: true, wrappedKey: true }, orderBy: { id: "asc" } });
  const report: RotationReport = { ...opts, total: rows.length, rewrapped: 0, failed: [] };
  for (const r of rows) {
    let next;
    try {
      next = rewrapDataKey({ releaseId: r.id, seriesId: r.seriesId, personId: r.depictedPersonId, keyId: r.keyId, wrappedKey: r.wrappedKey }, keys, opts.to);
    } catch {
      report.failed.push(r.id);
      continue;
    }
    if (!opts.dryRun) {
      const done = await prisma.modelRelease.updateMany({ where: { id: r.id, keyId: opts.from }, data: { keyId: next.keyId, wrappedKey: new Uint8Array(next.wrappedKey) } });
      if (done.count === 0) continue;
    }
    report.rewrapped++;
  }
  return report;
}
