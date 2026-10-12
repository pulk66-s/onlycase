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
  // Without a hash (unknown account or Google-only) we still run the computation so response time doesn't reveal whether the account exists.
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
  if (password.length < 10) throw new AppError("WEAK_PASSWORD", "Password must be at least 10 characters long.");
  if (password.length > 128) throw new AppError("WEAK_PASSWORD", "Password is too long (128 characters maximum).");
  if (password.toLowerCase().includes(email.split("@")[0].toLowerCase()) && email.split("@")[0].length >= 4) {
    throw new AppError("WEAK_PASSWORD", "Password must not contain your email address.");
  }
}
