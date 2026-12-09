import { execFile } from "node:child_process";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ReleaseCryptoError } from "@/lib/release-crypto";
import { RETENTION_DAYS } from "@/lib/retention";
import { resetDb } from "../../test/db";
import { deleteAccount } from "./account-deletion";
import { prisma } from "./db";
import { resetFlagCache } from "./flags";
import {
  decryptIdentity, encryptIdentity, identityRetentionKeyring, payloadOf, reportIdentityRetentionKey, revealIdentity,
} from "./identity-retention";
import { liftHold, placeHold } from "./legal";
import { hashPassword } from "./password";
import { purgeExpiredData } from "./retention";

/** Test keys only (random, never used anywhere else). */
const KEY = "Zk3v9QpL2mX8rT4wB6nH1cY7dF0sJ5gA3eK9uV2iO8Q=";
const OLD_KEY = "7c1f0e9a2b8d4c6e3f5a7b9c1d2e4f60718293a4b5c6d7e8f90a1b2c3d4e5f60";
const PASSWORD = "correct horse battery 9!";

const flag = (enabled: boolean) =>
  prisma.featureFlag.upsert({ where: { key: "retainDeletedIdentity" }, create: { key: "retainDeletedIdentity", enabled }, update: { enabled } }).then(resetFlagCache);

let userId: string;
let creatorUserId: string;
let errors: string[];

beforeEach(async () => {
  await resetDb();
  process.env.IDENTITY_RETENTION_KEY = KEY;
  errors = [];
  vi.spyOn(console, "error").mockImplementation((...args: unknown[]) => void errors.push(args.join(" ")));
  const passwordHash = await hashPassword(PASSWORD);
  userId = (await prisma.user.create({ data: { email: "Ann@Test.local", username: "ann", googleId: "g-ann", passwordHash, emailVerifiedAt: new Date() } })).id;
  creatorUserId = (await prisma.user.create({ data: { email: "cat@test.local", username: "cat" } })).id;
  await prisma.creator.create({ data: { userId: creatorUserId, handle: "cat-photos", displayName: "Cat Photos" } });
});
afterEach(() => {
  delete process.env.IDENTITY_RETENTION_KEY;
  delete process.env.IDENTITY_RETENTION_KEYS_PREVIOUS;
  vi.restoreAllMocks();
});

async function expectPseudonymised(id: string) {
  const after = await prisma.user.findUniqueOrThrow({ where: { id } });
  expect(after).toMatchObject({ email: `deleted-${id}@deleted.invalid`, username: `deleted-${id}`, passwordHash: null, googleId: null });
  expect(after.deletedAt).not.toBeNull();
}

describe("flag off (the default)", () => {
  it("keeps nothing and erases as before, even with a key", async () => {
    await deleteAccount(userId, PASSWORD);
    await expectPseudonymised(userId);
    expect(await prisma.retainedIdentity.count()).toBe(0);
    expect(errors).toEqual([]);
    expect(await reportIdentityRetentionKey()).toEqual([]);
  });
});

describe("flag on", () => {
  beforeEach(() => flag(true));

  it("writes one encrypted row from the row read before pseudonymisation; it decrypts to the payload", async () => {
    const before = await prisma.user.findUniqueOrThrow({ where: { id: userId } });
    await deleteAccount(userId, PASSWORD);
    await expectPseudonymised(userId);
    const row = await prisma.retainedIdentity.findUniqueOrThrow({ where: { userId } });
    const deletedAt = (await prisma.user.findUniqueOrThrow({ where: { id: userId } })).deletedAt;
    expect(row.deletedAt).toEqual(deletedAt);
    expect(row.keyId).toBe(identityRetentionKeyring().current!.id);
    // Nothing readable in the stored bytes.
    expect(Buffer.from(row.ciphertext).toString("latin1")).not.toContain("ann");
    expect(decryptIdentity(row, identityRetentionKeyring())).toEqual({
      email: "Ann@Test.local", username: "ann", googleId: "g-ann", createdAt: before.createdAt.toISOString(), creator: null,
    });
    expect(errors).toEqual([]);
  });

  it("keeps a creator's handle and display name (as they were before the deletion)", async () => {
    await deleteAccount(creatorUserId, undefined);
    const row = await prisma.retainedIdentity.findUniqueOrThrow({ where: { userId: creatorUserId } });
    const identity = decryptIdentity(row, identityRetentionKeyring());
    expect(identity).toMatchObject({ email: "cat@test.local", username: "cat", googleId: null, creator: { handle: "cat-photos", displayName: "Cat Photos" } });
    expect(Object.keys(identity).sort()).toEqual(["createdAt", "creator", "email", "googleId", "username"]);
  });

  it("without a usable key: the account is still erased, nothing is kept, an [identity-retention] error is logged", async () => {
    for (const bad of [undefined, "not-a-key", "0".repeat(64)]) {
      if (bad === undefined) delete process.env.IDENTITY_RETENTION_KEY;
      else process.env.IDENTITY_RETENTION_KEY = bad;
      errors = [];
      expect((await reportIdentityRetentionKey())[0]).toMatch(/^flag retainDeletedIdentity is on but IDENTITY_RETENTION_KEY /);
      expect(errors[0]).toMatch(/^\[identity-retention\] flag retainDeletedIdentity is on but IDENTITY_RETENTION_KEY/);
    }
    delete process.env.IDENTITY_RETENTION_KEY;
    errors = [];
    await deleteAccount(userId, PASSWORD);
    await expectPseudonymised(userId);
    expect(await prisma.retainedIdentity.count()).toBe(0);
    expect(errors).toEqual([`[identity-retention] IDENTITY_RETENTION_KEY is not set: account ${userId} was erased without its identity being retained (flag retainDeletedIdentity is on).`]);
    expect(errors.join("\n")).not.toContain("Ann@Test.local");
  });

  it("a key rotation: rows of the old key still decrypt with it in IDENTITY_RETENTION_KEYS_PREVIOUS", async () => {
    process.env.IDENTITY_RETENTION_KEY = OLD_KEY;
    await deleteAccount(userId, PASSWORD);
    process.env.IDENTITY_RETENTION_KEY = KEY;
    const row = await prisma.retainedIdentity.findUniqueOrThrow({ where: { userId } });
    expect(() => decryptIdentity(row, identityRetentionKeyring())).toThrow(ReleaseCryptoError);
    process.env.IDENTITY_RETENTION_KEYS_PREVIOUS = OLD_KEY;
    expect(decryptIdentity(row, identityRetentionKeyring()).email).toBe("Ann@Test.local");
  });

  it("under a legal hold: the erasure is still deferred, the row is written at closure, and the purge keeps it while held", async () => {
    const adminId = (await prisma.user.create({ data: { email: "admin@test.local", username: "admin", role: "ADMIN" } })).id;
    const hold = await placeHold(adminId, { entityType: "USER", ref: "ann", reason: "Requisition PV-7" });
    expect(await deleteAccount(userId, PASSWORD)).toEqual({ erasureDeferred: true });
    const u = await prisma.user.findUniqueOrThrow({ where: { id: userId } });
    expect(u).toMatchObject({ email: "Ann@Test.local", username: "ann", googleId: null, passwordHash: null });
    expect(u.erasureDeferredAt).not.toBeNull();
    const row = await prisma.retainedIdentity.findUniqueOrThrow({ where: { userId } });
    expect(row.deletedAt).toEqual(u.deletedAt);
    // Read before the closure cleared the Google link.
    expect(decryptIdentity(row, identityRetentionKeyring())).toMatchObject({ email: "Ann@Test.local", googleId: "g-ann" });
    const later = new Date(Date.now() + (RETENTION_DAYS.retainedIdentity + 1) * 86_400_000);
    await purgeExpiredData({ dryRun: false, now: later });
    expect(await prisma.retainedIdentity.count({ where: { userId } })).toBe(1);
    await liftHold(adminId, hold.id, "Case closed");
    await expectPseudonymised(userId);
    expect(await prisma.retainedIdentity.count({ where: { userId } })).toBe(1); // completing the erasure keeps the row
    await purgeExpiredData({ dryRun: false, now: later });
    expect(await prisma.retainedIdentity.count({ where: { userId } })).toBe(0);
  });
});

describe("encryption", () => {
  it("is bound to the user id and the key id", () => {
    const keyring = identityRetentionKeyring();
    const payload = payloadOf({ email: "a@b.c", username: "a", googleId: null, createdAt: new Date("2026-01-02T03:04:05.678Z") }, null);
    const sealed = encryptIdentity(payload, "u1", keyring);
    expect(decryptIdentity({ userId: "u1", ...sealed }, keyring)).toEqual({ ...payload, createdAt: "2026-01-02T03:04:05.678Z" });
    expect(() => decryptIdentity({ userId: "u2", ...sealed }, keyring)).toThrow(ReleaseCryptoError);
    expect(() => decryptIdentity({ userId: "u1", ...sealed, keyId: "0000000000000000" }, keyring)).toThrow(ReleaseCryptoError);
    const tampered = Buffer.from(sealed.ciphertext);
    tampered[tampered.length - 1] ^= 1;
    expect(() => decryptIdentity({ userId: "u1", keyId: sealed.keyId, ciphertext: tampered }, keyring)).toThrow(ReleaseCryptoError);
  });
});

describe("revealIdentity and npm run identity:reveal", () => {
  beforeEach(async () => {
    await flag(true);
    await deleteAccount(userId, PASSWORD);
  });

  it("refuses without a reason (nothing journaled), then decrypts and journals the reason only", async () => {
    await expect(revealIdentity({ userId, reason: "  " })).rejects.toMatchObject({ code: "INVALID_INPUT" });
    expect(await prisma.moderationLog.count()).toBe(0);
    await expect(revealIdentity({ userId: "nobody", reason: "x" })).rejects.toMatchObject({ code: "NOT_FOUND" });

    const { identity } = await revealIdentity({ userId, reason: "Réquisition TJ Paris n° 42" });
    expect(identity).toMatchObject({ email: "Ann@Test.local", username: "ann", googleId: "g-ann" });
    const log = await prisma.moderationLog.findFirstOrThrow({ where: { action: "IDENTITY_REVEAL" } });
    expect(log).toMatchObject({ adminId: null, targetType: "user", targetId: userId, targetLabel: "Retained identity", note: "Réquisition TJ Paris n° 42" });
    expect(JSON.stringify(log)).not.toMatch(/Ann@Test\.local|g-ann|"ann"/i);
  });

  it("the CLI: refuses without --reason (exit 1, nothing journaled); with one, prints the identity and journals", async () => {
    const cli = (...args: string[]) => new Promise<{ code: number; out: string }>((resolve) => {
      execFile("npx", ["tsx", "prisma/identity-reveal.ts", ...args], { env: process.env }, (e, stdout, stderr) =>
        resolve({ code: e ? Number((e as { code?: number }).code ?? 1) : 0, out: stdout + stderr }));
    });
    const refused = await cli("--user", userId);
    expect(refused.code).toBe(1);
    expect(refused.out).toContain("--reason is required");
    expect(refused.out).not.toContain("Ann@Test.local");
    expect(await prisma.moderationLog.count()).toBe(0);

    const ok = await cli("--user", userId, "--reason", "Requisition 2026-17");
    expect(ok.code).toBe(0);
    expect(JSON.parse(ok.out)).toMatchObject({ userId, email: "Ann@Test.local", username: "ann", googleId: "g-ann", creator: null });
    const logs = await prisma.moderationLog.findMany({ where: { action: "IDENTITY_REVEAL" } });
    expect(logs).toHaveLength(1);
    expect(logs[0].note).toBe("Requisition 2026-17");
    expect(JSON.stringify(logs)).not.toContain("Ann@Test.local");
  }, 60_000);
});
