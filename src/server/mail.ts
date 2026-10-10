import nodemailer, { type Transporter } from "nodemailer";
import { AppError } from "./errors";

export const appUrl = () => (process.env.APP_URL ?? "http://localhost:3000").replace(/\/$/, "");

type Mail = { to: string; subject: string; text: string };

let transport: Transporter | null = null;

/** Développement uniquement (MAIL_DEV_LINKS=1) : le dernier e-mail par destinataire, pour ouvrir son lien sans boîte mail. */
export const devLinksEnabled = () => process.env.MAIL_DEV_LINKS === "1" && process.env.NODE_ENV !== "production";
const g = globalThis as unknown as { devOutbox?: Map<string, string> };
export const devLinkFor = (email: string) => g.devOutbox?.get(email.trim().toLowerCase()) ?? null;

/**
 * Envoie un e-mail via SMTP_URL (ex. smtp://localhost:1025 avec Mailpit, voir `npm run mail:start`).
 * En développement, sans SMTP configuré, le message est affiché dans la console du serveur.
 */
export async function sendMail(mail: Mail) {
  if (devLinksEnabled()) {
    const link = mail.text.match(/https?:\/\/\S+/)?.[0];
    if (link) (g.devOutbox ??= new Map()).set(mail.to.trim().toLowerCase(), link);
  }
  const url = process.env.SMTP_URL;
  if (!url) {
    if (process.env.NODE_ENV === "production") throw new AppError("MAIL_UNAVAILABLE", "Aucun SMTP configuré");
    console.log(`\n📧 [mail de dev] à ${mail.to} — ${mail.subject}\n${mail.text}\n`);
    return;
  }
  transport ??= nodemailer.createTransport(url);
  await transport.sendMail({ from: process.env.MAIL_FROM ?? "OnlyCase <no-reply@onlycase.local>", ...mail });
}

export const mails = {
  verify: (to: string, link: string): Mail => ({
    to,
    subject: "Confirme ton adresse e-mail OnlyCase",
    text: `Bienvenue sur OnlyCase !\n\nConfirme ton adresse e-mail en ouvrant ce lien (valable 24 h) :\n${link}\n\nSi tu n'as pas créé de compte, ignore ce message.`,
  }),
  reset: (to: string, link: string): Mail => ({
    to,
    subject: "Réinitialise ton mot de passe OnlyCase",
    text: `Tu as demandé à changer ton mot de passe. Ouvre ce lien (valable 1 h) :\n${link}\n\nSi ce n'est pas toi, ignore ce message : ton mot de passe reste inchangé.`,
  }),
};
