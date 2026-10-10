import { randomBytes, scrypt, timingSafeEqual } from "node:crypto";
import { AppError } from "./errors";

const N = 16384, R = 8, P = 1, KEYLEN = 64;

const derive = (password: string, salt: Buffer) =>
  new Promise<Buffer>((res, rej) => scrypt(password, salt, KEYLEN, { N, r: R, p: P }, (e, k) => (e ? rej(e) : res(k))));

export async function hashPassword(password: string): Promise<string> {
  const salt = randomBytes(16);
  return `scrypt$${N}$${R}$${P}$${salt.toString("base64")}$${(await derive(password, salt)).toString("base64")}`;
}

export async function verifyPassword(password: string, stored: string | null): Promise<boolean> {
  // Sans hash (compte inconnu ou Google seul) on fait quand même le calcul pour ne pas révéler l'existence du compte par le temps de réponse.
  const parts = stored?.split("$");
  if (!parts || parts.length !== 6 || parts[0] !== "scrypt") {
    await derive(password, Buffer.alloc(16));
    return false;
  }
  const expected = Buffer.from(parts[5], "base64");
  const actual = await derive(password, Buffer.from(parts[4], "base64"));
  return expected.length === actual.length && timingSafeEqual(expected, actual);
}

export function assertStrongPassword(password: string, email: string) {
  if (password.length < 10) throw new AppError("WEAK_PASSWORD", "Le mot de passe doit faire au moins 10 caractères.");
  if (password.length > 128) throw new AppError("WEAK_PASSWORD", "Le mot de passe est trop long (128 caractères maximum).");
  if (password.toLowerCase().includes(email.split("@")[0].toLowerCase()) && email.split("@")[0].length >= 4) {
    throw new AppError("WEAK_PASSWORD", "Le mot de passe ne doit pas contenir ton adresse e-mail.");
  }
}
