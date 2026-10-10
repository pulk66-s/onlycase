import { createHash, createHmac, randomBytes } from "node:crypto";

/**
 * Tirage vérifiable : chaque ouverture utilise HMAC-SHA256(graine serveur, "graineClient:nonce").
 * Le hash de la graine serveur est publié avant les tirages ; la graine est révélée à sa rotation,
 * ce qui permet à l'utilisateur de recalculer tous ses tirages.
 */

export const newSalt = () => randomBytes(32).toString("hex");
/** Graine serveur = HMAC-SHA256(clé maître, sel). La clé maître n'est jamais en base : lire la base ne suffit pas pour prédire un tirage. */
export const deriveServerSeed = (masterKey: string, salt: string) =>
  createHmac("sha256", masterKey).update(`onlycase-server-seed:${salt}`).digest("hex");
export const hashSeed = (seed: string) => createHash("sha256").update(seed).digest("hex");

/** Deux nombres uniformes dans [0, 1) : u1 pour la rareté, u2 pour la photo. */
export function drawFloats(serverSeed: string, clientSeed: string, nonce: number): [number, number] {
  const h = createHmac("sha256", serverSeed).update(`${clientSeed}:${nonce}`).digest();
  return [h.readUInt32BE(0) / 2 ** 32, h.readUInt32BE(4) / 2 ** 32];
}
