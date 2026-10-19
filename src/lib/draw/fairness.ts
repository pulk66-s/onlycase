import { createHash, createHmac, randomBytes } from "node:crypto";

/**
 * Provably fair draw: each opening uses HMAC-SHA256(server seed, "clientSeed:nonce").
 * The server seed hash is published before the draws; the seed is revealed on rotation,
 * which lets the user recompute all their draws.
 */

export const newSalt = () => randomBytes(32).toString("hex");
/** Server seed = HMAC-SHA256(master key, salt). The master key is never in the database: reading the database is not enough to predict a draw. */
export const deriveServerSeed = (masterKey: string, salt: string) =>
  createHmac("sha256", masterKey).update(`onlycase-server-seed:${salt}`).digest("hex");
export const hashSeed = (seed: string) => createHash("sha256").update(seed).digest("hex");

/** Three uniform numbers in [0, 1): u1 for the rarity, u2 for the photo, u3 for the foil (see foil.ts). */
export function drawFloats(serverSeed: string, clientSeed: string, nonce: number): [number, number, number] {
  const h = createHmac("sha256", serverSeed).update(`${clientSeed}:${nonce}`).digest();
  return [h.readUInt32BE(0) / 2 ** 32, h.readUInt32BE(4) / 2 ** 32, h.readUInt32BE(8) / 2 ** 32];
}
