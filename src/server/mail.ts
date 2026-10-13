import nodemailer, { type Transporter } from "nodemailer";
import type { Locale } from "@/i18n/config";
import { translator } from "@/i18n/translate";
import { AppError } from "./errors";

export const appUrl = () => (process.env.APP_URL ?? "http://localhost:3000").replace(/\/$/, "");

type Mail = { to: string; subject: string; text: string };

let transport: Transporter | null = null;

/** Development only (MAIL_DEV_LINKS=1): the latest email per recipient, to open its link without a mailbox. */
export const devLinksEnabled = () => process.env.MAIL_DEV_LINKS === "1" && process.env.NODE_ENV !== "production";
const g = globalThis as unknown as { devOutbox?: Map<string, string> };
export const devLinkFor = (email: string) => g.devOutbox?.get(email.trim().toLowerCase()) ?? null;

/**
 * Sends an email via SMTP_URL (e.g. smtp://localhost:1025 with Mailpit, see `npm run mail:start`).
 * In development, without SMTP configured, the message is printed to the server console.
 */
export async function sendMail(mail: Mail) {
  if (devLinksEnabled()) {
    const link = mail.text.match(/https?:\/\/\S+/)?.[0];
    if (link) (g.devOutbox ??= new Map()).set(mail.to.trim().toLowerCase(), link);
  }
  const url = process.env.SMTP_URL;
  if (!url) {
    if (process.env.NODE_ENV === "production") throw new AppError("MAIL_UNAVAILABLE", "No SMTP configured");
    console.log(`\n📧 [dev mail] to ${mail.to} — ${mail.subject}\n${mail.text}\n`);
    return;
  }
  transport ??= nodemailer.createTransport(url);
  await transport.sendMail({ from: process.env.MAIL_FROM ?? "OnlyCase <no-reply@onlycase.local>", ...mail });
}

export const mails = {
  verify: (to: string, link: string, locale: Locale = "en"): Mail => {
    const t = translator(locale);
    return {
      to,
      subject: t("Confirm your OnlyCase email address"),
      text: t("Welcome to OnlyCase!\n\nConfirm your email address by opening this link (valid for 24 hours):\n{link}\n\nIf you didn't create an account, ignore this message.", { link }),
    };
  },
  reset: (to: string, link: string, locale: Locale = "en"): Mail => {
    const t = translator(locale);
    return {
      to,
      subject: t("Reset your OnlyCase password"),
      text: t("You asked to change your password. Open this link (valid for 1 hour):\n{link}\n\nIf this wasn't you, ignore this message: your password is unchanged.", { link }),
    };
  },
  selfExclusion: (to: string, until: Date, locale: Locale = "en"): Mail => {
    const t = translator(locale);
    const date = new Intl.DateTimeFormat(locale, { dateStyle: "long" }).format(until);
    return {
      to,
      subject: t("Your self-exclusion is active"),
      text: t("You excluded yourself from OnlyCase until {date}.\n\nUntil then you cannot buy or craft cases; this cannot be lifted early. You can still browse your collection.\n\nIf you need help: Joueurs Info Service, 09 74 75 13 13 (France, 7 days a week).", { date }),
    };
  },
};
