import nodemailer, { type Transporter } from "nodemailer";
import type { FeatureRequestStatus } from "@/generated/prisma/client";
import type { Locale } from "@/i18n/config";
import { translator } from "@/i18n/translate";
import type { SpendAlertLevel } from "@/lib/spend-alert";
import type { SellerSnapshot } from "./invoices";
import { accessRequestedHtml, esc, fullName, type RequestInfo } from "./access-email";
import { BETA_WELCOME_SUBJECT, betaWelcomeHtml, betaWelcomeText } from "./beta-welcome-email";
import { broadcastFooter, broadcastHtml, htmlToText, personalize } from "./broadcast-email";
import { recordEmail } from "./email-log";
import type { ReviewAlert } from "./review-alerts";
import { AppError } from "./errors";

export const appUrl = () => (process.env.APP_URL ?? "http://localhost:3000").replace(/\/$/, "");

/** `kind` names the template in the email log (admin panel, "Email log" tab). */
type Mail = { to: string; kind: string; subject: string; text: string; html?: string; headers?: Record<string, string> };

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
  const { kind, ...message } = mail;
  const entry = { to: mail.to, kind, subject: mail.subject };
  try {
    const url = process.env.SMTP_URL;
    if (!url) {
      if (process.env.NODE_ENV === "production") throw new AppError("MAIL_UNAVAILABLE", "No SMTP configured");
      console.log(`\n📧 [dev mail] to ${mail.to} — ${mail.subject}\n${mail.text}\n`);
    } else {
      // Explicit timeouts (nodemailer waits up to 2 min to connect, 10 min on an idle socket): a stuck SMTP server fails
      // the copy in seconds instead of holding a broadcast delivery (and a shutdown drain) for minutes.
      transport ??= nodemailer.createTransport({ url, connectionTimeout: 20_000, greetingTimeout: 20_000, socketTimeout: 20_000 });
      await transport.sendMail({ from: process.env.MAIL_FROM ?? "OnlyCase <no-reply@onlycase.local>", ...message });
    }
  } catch (e) {
    await recordEmail({ ...entry, status: "FAILED", error: (e as Error).message });
    throw e;
  }
  await recordEmail({ ...entry, status: "SENT" });
}

export const mails = {
  /**
   * A message written by the super admin; `{username}` in the subject or body is replaced for each recipient. `unsubscribe`
   * (a weekly newsletter): the member's unsubscribe link, put in place of `{unsubscribe}` and in the List-Unsubscribe headers
   * (one-click unsubscribe from the mail app, RFC 8058).
   */
  broadcast: (to: { email: string; username: string }, msg: { subject: string; body: string; html?: boolean }, locale: Locale = "en", extra: { unsubscribe?: string } = {}): Mail => {
    const subject = personalize(msg.subject, to);
    const headers = extra.unsubscribe ? { "List-Unsubscribe": `<${extra.unsubscribe}>`, "List-Unsubscribe-Post": "List-Unsubscribe=One-Click" } : undefined;
    if (msg.html) {
      // A complete email written by the super admin: sent as is, the username escaped since it lands in HTML.
      const html = personalize(msg.body, { username: esc(to.username) }).replaceAll("{unsubscribe}", esc(extra.unsubscribe ?? appUrl()));
      // A newsletter's own footer already says why the member receives it, with the unsubscribe link: no second one.
      const text = extra.unsubscribe ? htmlToText(html) : `${htmlToText(html)}\n\n--\n${broadcastFooter(locale, appUrl())}`;
      return { to: to.email, kind: "BROADCAST", subject, html, text, ...(headers ? { headers } : {}) };
    }
    const body = personalize(msg.body, to);
    return { to: to.email, kind: "BROADCAST", subject, text: `${body}\n\n--\n${broadcastFooter(locale, appUrl())}`, html: broadcastHtml(subject, body, locale, appUrl()) };
  },
  verify: (to: string, link: string, locale: Locale = "en"): Mail => {
    const t = translator(locale);
    return {
      to,
      kind: "VERIFY",
      subject: t("Confirm your OnlyCase email address"),
      text: t("Welcome to OnlyCase!\n\nConfirm your email address by opening this link (valid for 24 hours):\n{link}\n\nIf you didn't create an account, ignore this message.", { link }),
    };
  },
  accessGranted: (to: string, link: string, locale: Locale = "en"): Mail => {
    const t = translator(locale);
    return {
      to,
      kind: "ACCESS_GRANTED",
      subject: t("Your OnlyCase beta access is ready"),
      text: t("Good news: your request to join the OnlyCase beta has been approved.\n\nCreate your account with this email address here:\n{link}\n\nSee you soon!", { link }),
    };
  },
  /** `approve`/`reject`: signed one-click links (see access-email.ts), null when EMAIL_ACTION_SECRET isn't set. */
  accessRequested: (to: string, req: RequestInfo, links: { panel: string; approve: string | null; reject: string | null }, locale: Locale = "en"): Mail => {
    const t = translator(locale);
    return {
      to,
      kind: "ACCESS_REQUESTED",
      subject: t("New OnlyCase beta access request: {name}", { name: fullName(req) }),
      text: [
        t("{name} ({email}) asked to join the beta.", { name: fullName(req), email: req.email }),
        req.creator ? t("They would like to publish collections as a creator.") : null,
        req.referrer ? t("Referred by @{username}.", { username: req.referrer }) : null,
        req.message ? `\n« ${req.message} »\n` : null,
        links.approve && links.reject ? `${t("Accept")}: ${links.approve}\n${t("Decline")}: ${links.reject}\n` : null,
        t("Approve or decline it in the moderation panel, \"Beta access\" tab:\n{link}", { link: links.panel }),
      ].filter(Boolean).join("\n"),
      html: accessRequestedHtml(req, links, locale),
    };
  },
  /** To the super admin, on Monday: the draft of last week's newsletter is ready to review (src/server/newsletter.ts). */
  newsletterReady: (to: string, n: { week: string; from: string; to: string; items: number; included: number }, link: string, locale: Locale = "en"): Mail => {
    const t = translator(locale);
    return {
      to,
      kind: "NEWSLETTER_READY",
      subject: t("Newsletter {week} ready to review", { week: n.week }),
      text: [
        t("The draft of the newsletter for the week of {from} to {to} is ready: {included} of {items} items ticked.", { from: n.from, to: n.to, included: n.included, items: n.items }),
        t("Nothing is sent to the members until you send it. Review it, edit it, send yourself a test, then send it or skip the week:"),
        link,
      ].join("\n\n"),
    };
  },
  /** A member suggested a feature (beta board). Attachments are listed, not attached: they stay behind the access checks. */
  featureRequested: (to: string, req: { title: string; description: string; author: string; files: string[] }, link: string, locale: Locale = "en"): Mail => {
    const t = translator(locale);
    return {
      to,
      kind: "FEATURE_REQUESTED",
      subject: t("New feature request: {title}", { title: req.title }),
      text: [
        t("@{author} suggested a feature:", { author: req.author }),
        `\n${req.title}\n\n${req.description}\n`,
        req.files.length ? `${t("Attachments:")}\n${req.files.map((f) => `- ${f}`).join("\n")}\n` : null,
        t("Accept it, turn it down or update its progress on the board:\n{link}", { link }),
      ].filter(Boolean).join("\n"),
    };
  },
  /** A new comment on a feature request the recipient follows (they suggested it, commented on it or voted for it). */
  featureCommented: (to: string, c: { title: string; author: string; body: string; reply: boolean }, link: string, locale: Locale = "en"): Mail => {
    const t = translator(locale);
    const excerpt = c.body.length > FEATURE_EXCERPT ? `${c.body.slice(0, FEATURE_EXCERPT)}…` : c.body;
    return {
      to,
      kind: "FEATURE_COMMENTED",
      subject: t("New comment on “{title}”", { title: c.title }),
      text: [
        c.reply ? t("@{author} replied in the discussion of the feature request “{title}”:", { author: c.author, title: c.title })
          : t("@{author} commented on the feature request “{title}”:", { author: c.author, title: c.title }),
        `\n« ${excerpt} »\n`,
        t("Read the discussion and answer on the board:\n{link}", { link }),
        "",
        featureFollowFooter(t),
      ].join("\n"),
    };
  },
  /** A feature request the recipient follows was accepted, turned down, moved to another step, or got a new answer from the team. */
  featureStatusChanged: (to: string, c: { title: string; status: FeatureRequestStatus; response: string | null }, link: string, locale: Locale = "en"): Mail => {
    const t = translator(locale);
    return {
      to,
      kind: "FEATURE_STATUS_CHANGED",
      subject: t("Feature request update: {title}", { title: c.title }),
      text: [
        t("The feature request “{title}” is now: {status}.", { title: c.title, status: t(FEATURE_STATUS_LABEL[c.status]) }),
        c.response ? `\n${t("The team's answer:")}\n« ${c.response} »\n` : "",
        t("Follow it on the board:\n{link}", { link }),
        "",
        featureFollowFooter(t),
      ].join("\n"),
    };
  },
  /** Something new to moderate (feedback, report, submitted collection…), with a link to its tab in the moderation panel. */
  toReview: (to: string, alert: ReviewAlert, link: string, locale: Locale = "en"): Mail => {
    const t = translator(locale);
    return {
      to,
      kind: alert.kind,
      subject: alert.subject(t),
      text: [...alert.lines(t).filter((l) => l !== null), "", t("Review it in the moderation panel:\n{link}", { link })].join("\n"),
    };
  },
  reset: (to: string, link: string, locale: Locale = "en"): Mail => {
    const t = translator(locale);
    return {
      to,
      kind: "RESET",
      subject: t("Reset your OnlyCase password"),
      text: t("You asked to change your password. Open this link (valid for 1 hour):\n{link}\n\nIf this wasn't you, ignore this message: your password is unchanged.", { link }),
    };
  },
  accessApproved: (to: string, firstName: string, link: string, locale: Locale = "en"): Mail => {
    const t = translator(locale);
    return {
      to,
      kind: "ACCESS_APPROVED",
      subject: t("Your OnlyCase beta access"),
      text: t("Hello {name},\n\nYour request to join the OnlyCase beta has been approved. Create your account with this link (valid for 14 days):\n{link}\n\nDuring the beta, use the Feedback button in the app to tell us about any problem.", { name: firstName, link }),
    };
  },
  /** Sent once to every account created during the closed beta. */
  betaWelcome: (to: string): Mail => ({ to, kind: "BETA_WELCOME", subject: BETA_WELCOME_SUBJECT, text: betaWelcomeText(appUrl()), html: betaWelcomeHtml(appUrl()) }),
  accessRejected: (to: string, firstName: string, locale: Locale = "en"): Mail => {
    const t = translator(locale);
    return {
      to,
      kind: "ACCESS_REJECTED",
      subject: t("Your OnlyCase beta request"),
      text: t("Hello {name},\n\nThank you for your interest in OnlyCase. We can't open an account for you during this beta, which has a limited number of places. We'll let you know when OnlyCase opens more widely.", { name: firstName }),
    };
  },
  selfExclusion: (to: string, until: Date, locale: Locale = "en"): Mail => {
    const t = translator(locale);
    const date = new Intl.DateTimeFormat(locale, { dateStyle: "long" }).format(until);
    return {
      to,
      kind: "SELF_EXCLUSION",
      subject: t("Your self-exclusion is active"),
      text: t("You excluded yourself from OnlyCase until {date}.\n\nUntil then you cannot buy or craft cases; this cannot be lifted early. You can still browse your collection.\n\nIf you need help: Joueurs Info Service, 09 74 75 13 13 (France, 7 days a week).", { date }),
    };
  },
  receipt: (to: string, r: Receipt, locale: Locale = "en"): Mail => {
    const t = translator(locale);
    const money = (c: number) => new Intl.NumberFormat(locale, { style: "currency", currency: r.currency }).format(c / 100);
    const dateTime = new Intl.DateTimeFormat(locale, { dateStyle: "long", timeStyle: "short" });
    const rate = `${new Intl.NumberFormat(locale, { maximumFractionDigits: 2 }).format(r.vatRateBps / 100)} %`;
    return {
      to,
      kind: "RECEIPT",
      subject: t("Your OnlyCase invoice {number}", { number: r.number }),
      text: t(
        "Thank you for your purchase on OnlyCase.\n\nInvoice: {number}\nDate: {date}\nItem: {item}\nQuantity: {quantity}\nTotal excl. VAT: {net}\nVAT ({rate}): {vat}\nTotal paid (VAT included): {total}\nPayment: {provider}\n\nView, print or save your invoice as PDF: {invoiceUrl}\n\nSeller: {seller}, {address}. Contact: {contact}.\n\nImmediate delivery: your openings were dealt as soon as the payment was confirmed. As you requested, and as you acknowledged on {waiverDate}, you lose your right of withdrawal for this digital content once it is delivered.\nTerms of Sale: {terms}\n\nResults are random and have no monetary value; the odds are published at {odds}. Keep this email as your proof of purchase.",
        {
          number: r.number, date: dateTime.format(r.issuedAt), item: r.item, quantity: r.quantity, net: money(r.netCents), rate, vat: money(r.vatCents),
          total: money(r.totalCents), provider: r.provider, invoiceUrl: `${appUrl()}/api/me/invoices/${r.invoiceId}`,
          seller: r.seller.name, address: r.seller.address, contact: r.seller.email,
          waiverDate: dateTime.format(r.waivedAt ?? r.issuedAt), terms: `${appUrl()}/legal/cgv`, odds: `${appUrl()}/legal/jeu-responsable`,
        },
      ),
    };
  },
  /** A subscription stopped without the member asking (see SUBSCRIPTION_END_REASON): why, and what happens to the cases already credited. */
  subscriptionEnded: (to: string, s: { reason: string; plan: string; creator: string; credits: number }, locale: Locale = "en"): Mail => {
    const t = translator(locale);
    const vars = { plan: s.plan, creator: s.creator, link: `${appUrl()}/#abonnements` };
    return {
      to,
      kind: "SUBSCRIPTION_ENDED",
      subject: t("Your subscription “{plan}” has ended", vars),
      text: [
        t("Your subscription “{plan}” to {creator} has ended:", vars),
        t(SUBSCRIPTION_END_REASON[s.reason] ?? "it could not be renewed."),
        "",
        t("It will not be renewed and you will not be charged for it any more."),
        s.credits > 0
          ? t.plural(s.credits, { one: "The case already credited stays usable: {n} case left to open, whenever you like.", other: "The cases already credited stay usable: {n} cases left to open, whenever you like." })
          : t("The cases already credited stay usable, and everything you opened stays in your collection."),
        "",
        t("See your subscriptions: {link}", vars),
      ].join("\n"),
    };
  },
  /**
   * Confirms a cancellation the member asked for (flag subscriptionCancellation, L.215-1-1 C. conso): when it was received, the date
   * it takes effect and its effects, on a durable medium. Dates and times in Paris time.
   */
  subscriptionCancelled: (to: string, c: {
    reference: string; plan: string; creator: string; credits: number; free: boolean; receivedAt: Date; effectiveAt: Date; immediate: boolean;
  }, locale: Locale = "en"): Mail => {
    const t = translator(locale);
    const when = (d: Date) => new Intl.DateTimeFormat(locale, { dateStyle: "long", timeStyle: "short", timeZone: "Europe/Paris" }).format(d);
    const vars = { plan: c.plan, creator: c.creator, received: when(c.receivedAt), effective: when(c.effectiveAt), reference: c.reference, link: `${appUrl()}/#abonnements` };
    return {
      to,
      kind: "SUBSCRIPTION_CANCELLED",
      subject: t("Cancellation of your subscription “{plan}” confirmed", vars),
      text: [
        t("We received your cancellation of the subscription “{plan}” to {creator} on {received} (Paris time).", vars),
        "",
        t("Subscription reference: {reference}", vars),
        t("Cancellation takes effect on: {effective} (Paris time)", vars),
        "",
        c.immediate
          ? t("Its first payment had not gone through: the subscription ended at once and nothing will be charged for it.")
          : `${t("Until then the subscription stays as it is; after that date it will not be renewed.")} ${c.free ? t("No more free cases will be credited.") : t("You will not be charged for it any more.")}`,
        c.credits > 0
          ? t.plural(c.credits, { one: "The case already credited stays usable: {n} case left to open, whenever you like.", other: "The cases already credited stay usable: {n} cases left to open, whenever you like." })
          : t("The cases already credited stay usable, and everything you opened stays in your collection."),
        ...(c.immediate ? [] : [t("Changed your mind? You can resume the subscription from your profile until that date.")]),
        "",
        t("See your subscriptions: {link}", vars),
        t("Keep this email: it confirms your cancellation."),
      ].join("\n"),
    };
  },
  spendAlert: (to: string, a: { level: SpendAlertLevel; spentCents: number; limitCents: number | null }, locale: Locale = "en"): Mail => {
    const t = translator(locale);
    const fmt = (c: number) => new Intl.NumberFormat(locale, { style: "currency", currency: "EUR" }).format(c / 100);
    const vars = { spent: fmt(a.spentCents), limit: a.limitCents === null ? "" : fmt(a.limitCents), profile: `${appUrl()}/#limite` };
    const help = t("Spending more than planned? You can lower your limit, or exclude yourself for a while, from your profile: {profile}\nJoueurs Info Service: 09 74 75 13 13 (France, 7 days a week).", vars);
    const body =
      a.level === "NEAR_LIMIT" ? t("You have spent {spent} over the last 7 days, close to your weekly limit of {limit}.", vars)
      : a.level === "LIMIT_REACHED" ? t("You have reached your weekly spending limit of {limit} ({spent} spent over the last 7 days). Purchases are paused until your spending falls back below it.", vars)
      : t("You have spent {spent} over the last 7 days and you have not set a spending limit.", vars);
    return { to, kind: "SPEND_ALERT", subject: t("Spending alert on OnlyCase"), text: `${body}\n\n${help}\n\n${t("You can turn these alerts off in your profile.")}` };
  },
  /**
   * A sign-in from a device the account hasn't used for 90 days (flag loginAlerts, src/server/login-alerts.ts). Plain text
   * (no tracking pixel); the date in Paris time, the browser and system, the method; never the address, not even part of
   * it: the member can't act on it, and the mail is a copy that may be forwarded or read over a shoulder.
   */
  loginAlert: (to: string, a: { at: Date; browser: string | null; os: string | null; method: "password" | "google"; twoFactor: boolean }, locale: Locale = "en"): Mail => {
    const t = translator(locale);
    const date = new Intl.DateTimeFormat(locale, { dateStyle: "long", timeStyle: "short", timeZone: "Europe/Paris" }).format(a.at);
    const device = t("{browser} on {os}", { browser: a.browser ?? t("Unknown browser"), os: a.os ?? t("unknown system") });
    const first = a.method === "google" ? t("Google account") : t("Email and password");
    const method = a.twoFactor ? t("{method}, then a two-factor code", { method: first }) : first;
    return {
      to,
      kind: "LOGIN_ALERT",
      subject: t("New sign-in to your OnlyCase account"),
      text: t(
        "Someone just signed in to your OnlyCase account from a device that hasn't been used on it in the last 90 days.\n\nDate: {date} (Paris time)\nDevice (approximate): {device}\nMethod: {method}\n\nIf it was you, there is nothing to do.\n\nIf it wasn't you, change your password right away with this link:\n{link}\nChanging it signs out every open session.",
        { date, device, method, link: `${appUrl()}/?forgot=1` },
      ),
    };
  },
};

/** Why a subscription ended, as told to the member; keys are `Subscription.endReason` (src/server/subscriptions.ts, endReasonOf). */
export const SUBSCRIPTION_END_REASON: Record<string, string> = {
  PLAN_WITHDRAWN: "the creator no longer offers this subscription.",
  CASE_UNAVAILABLE: "the drop it delivers is no longer on sale.",
  ACCOUNT_CLOSED: "your account can no longer make purchases (account closed or suspended, or a required confirmation is missing).",
  PAYMENT_FAILED: "the payment for the renewal did not go through.",
  SPEND_LIMIT_REACHED: "the renewal would have exceeded your weekly spending limit.",
  SELF_EXCLUDED: "your self-exclusion stops every renewal.",
};

/** How much of a comment the notification email quotes. */
const FEATURE_EXCERPT = 500;
/** Same labels as the board (src/components/feature-requests.tsx). */
const FEATURE_STATUS_LABEL: Record<FeatureRequestStatus, string> = {
  SUBMITTED: "Waiting for review", ACCEPTED: "Accepted", IN_PROGRESS: "In development", TESTING: "Testing", SHIPPED: "Shipped", REJECTED: "Rejected",
};
const featureFollowFooter = (t: (s: string) => string) =>
  t("You get this email because you follow this request (you suggested it, commented on it or voted for it). To stop, open it on the board and click “Unfollow”.");

export type Receipt = {
  invoiceId: string; number: string; issuedAt: Date; waivedAt: Date | null; item: string; quantity: number; currency: string; provider: string;
  totalCents: number; netCents: number; vatCents: number; vatRateBps: number; seller: SellerSnapshot;
};
