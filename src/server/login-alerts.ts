import { asLocale } from "@/i18n/config";
import { inBackground } from "./background";
import { prisma } from "./db";
import { deviceKey, deviceOf } from "./device";
import { AppError } from "./errors";
import { isEnabled } from "./flags";
import { mails, sendMail } from "./mail";
import { rateLimit } from "./ratelimit";

/**
 * New sign-in alerts (flag loginAlerts): after a successful interactive sign-in (password, Google, or the two-factor code
 * step that completes either), an email when the device (browser family, system, network: src/server/device.ts) hasn't
 * signed in to this account in the last 90 days.
 *
 * Nothing new is stored: the devices seen are those of the connection log (ConnectionLog, kept 1 year, src/server/connection-log.ts),
 * its successful rows of methods password, google and register (an API token is no device). No email:
 * - for the account's first sign-in after sign-up (no earlier successful password or Google sign-in: a "register" row only
 *   says the account was created), nor for an account with no earlier sign-in at all;
 * - when the device was seen in the window;
 * - more than once per account per hour (the rate limiter, key `login-alert:<userId>`; counted only when an email is due);
 * - for an erased account.
 * The check runs after the answer (inBackground), so a sign-in never waits on it nor on SMTP, and its failure is only logged.
 * While the flag is off, only the flag is read: nothing is written or sent.
 */
export const LOGIN_ALERT_WINDOW_DAYS = 90;
export const LOGIN_ALERT_EVERY_MS = 3_600_000;
const DEVICE_METHODS = ["password", "google", "register"];
const SIGN_IN_METHODS = ["password", "google"];

export type LoginAlertOutcome = "off" | "missing" | "gone" | "first" | "known" | "burst" | "sent";

/** Starts the check for the sign-in logged as `logId` (nothing when the log row couldn't be written). */
export function alertIfNewDevice(logId: string | null, opts: { twoFactor?: boolean } = {}) {
  if (logId) inBackground("login alert", () => checkNewDevice(logId, opts));
}

export async function checkNewDevice(logId: string, { twoFactor = false }: { twoFactor?: boolean } = {}): Promise<LoginAlertOutcome> {
  if (!(await isEnabled("loginAlerts"))) return "off";
  const row = await prisma.connectionLog.findUnique({ where: { id: logId } });
  if (!row?.userId || !row.success || !SIGN_IN_METHODS.includes(row.method)) return "missing";
  const user = await prisma.user.findUnique({ where: { id: row.userId }, select: { email: true, locale: true, deletedAt: true } });
  if (!user || user.deletedAt) return "gone";
  const before = { userId: row.userId, success: true, id: { not: row.id }, createdAt: { lte: row.createdAt } };
  const earlier = await prisma.connectionLog.findFirst({ where: { ...before, method: { in: SIGN_IN_METHODS } }, select: { id: true } });
  if (!earlier) return "first";
  const since = new Date(row.createdAt.getTime() - LOGIN_ALERT_WINDOW_DAYS * 86_400_000);
  const seen = await prisma.connectionLog.findMany({
    where: { ...before, method: { in: DEVICE_METHODS }, createdAt: { gte: since, lte: row.createdAt } },
    select: { ip: true, userAgent: true },
    distinct: ["ip", "userAgent"],
  });
  const device = deviceOf(row.userAgent, row.ip);
  const key = deviceKey(device);
  if (seen.some((s) => deviceKey(deviceOf(s.userAgent, s.ip)) === key)) return "known";
  try {
    await rateLimit(`login-alert:${row.userId}`, 1, LOGIN_ALERT_EVERY_MS);
  } catch (e) {
    if (e instanceof AppError && e.code === "RATE_LIMITED") return "burst";
    throw e;
  }
  const method = row.method === "google" ? "google" : "password";
  await sendMail(mails.loginAlert(user.email, { at: row.createdAt, browser: device.browser, os: device.os, method, twoFactor }, asLocale(user.locale)));
  return "sent";
}
