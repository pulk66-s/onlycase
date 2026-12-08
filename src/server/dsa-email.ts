import type { DecisionGround, DsaDecision, NoticeReason } from "@/generated/prisma/client";
import type { Locale } from "@/i18n/config";
import { translator } from "@/i18n/translate";

/**
 * E-mails of the Digital Services Act flows (src/server/dsa.ts): the acknowledgement of a notice (art. 16(4)), the decision
 * sent to the notifier (art. 16(5)), the statement of reasons sent to the person affected (art. 17) and the outcome of an
 * internal complaint (art. 20(5)). Plain text, in the recipient's language; no media URL. The acknowledgement goes to an address
 * typed into a public form: it never repeats anything the sender wrote (reference, category and time only).
 * Mirrored in Rust (rust/crates/mail/src/dsa_email.rs), checked against rust/tools/mail-golden.ts.
 */
type Mail = { to: string; kind: string; subject: string; text: string };

/** Labels of the categories of illegal content, as the notifier picked them. */
export const NOTICE_REASON_LABEL: Record<NoticeReason, string> = {
  CHILD_SEXUAL_ABUSE: "Child sexual abuse material",
  NON_CONSENSUAL_INTIMATE: "Intimate images shared without consent",
  HATE_OR_VIOLENCE: "Hate speech, threats or incitement to violence",
  TERRORISM: "Terrorist content",
  INTELLECTUAL_PROPERTY: "Copyright or trademark infringement",
  PRIVACY: "Privacy or image rights violation",
  SCAM_OR_FRAUD: "Scam, fraud or illegal sale",
  OTHER_ILLEGAL: "Other illegal content",
};

/** The decision, as told to the notifier. */
const NOTIFIER_DECISION: Record<DsaDecision, string> = {
  NO_ACTION: "No action: we found neither illegal content nor a breach of our terms.",
  REMOVED: "The content was removed.",
  RESTRICTED: "Access to the content was restricted.",
  ACCOUNT_SUSPENDED: "The account that published the content was suspended.",
};

/** The decision, as told to the person it affects. */
const AFFECTED_DECISION: Record<DsaDecision, string> = {
  NO_ACTION: "No action.",
  REMOVED: "Your content was removed: nobody can see it any more.",
  RESTRICTED: "Your content was restricted: it is off sale and no longer shown in the catalogue.",
  ACCOUNT_SUSPENDED: "Your account was suspended: you can no longer sign in, and your collections are off sale.",
};

/** Time of receipt in the acknowledgement: UTC, the same in every language (`2026-12-01 09:35 UTC`). */
export const receivedAtText = (d: Date) => `${d.toISOString().slice(0, 16).replace("T", " ")} UTC`;

const REDRESS_OUT_OF_COURT = "Out-of-court settlement: you can turn to a dispute settlement body certified under article 21 of the Digital Services Act (list published by the European Commission).";
const REDRESS_COURTS = "Courts: you can also bring the matter before the competent court at any time.";

export const dsaMails = {
  noticeReceived: (to: string, n: { ref: string; reason: NoticeReason; receivedAt: string }, home: string, locale: Locale = "en"): Mail => {
    const t = translator(locale);
    return {
      to,
      kind: "DSA_NOTICE_RECEIVED",
      subject: t("We received your report (ref. {ref})", { ref: n.ref }),
      text: [
        t("Hello,"),
        t("We received your report of illegal content on OnlyCase."),
        [t("Reference: {ref}", { ref: n.ref }), t("Category: {reason}", { reason: t(NOTICE_REASON_LABEL[n.reason]) }), t("Received: {date}", { date: n.receivedAt })].join("\n"),
        t("A moderator reviews it, without automated decision-making, and we will e-mail you the decision. You have nothing else to do."),
        t("How we handle reports: {link}", { link: `${home}/dsa` }),
      ].join("\n\n"),
    };
  },

  noticeDecided: (to: string, n: { ref: string; target: string; decision: DsaDecision; appealLink: string }, home: string, locale: Locale = "en"): Mail => {
    const t = translator(locale);
    return {
      to,
      kind: "DSA_NOTICE_DECIDED",
      subject: t("Decision on your report (ref. {ref})", { ref: n.ref }),
      text: [
        t("Hello,"),
        t("Our moderators reviewed your report about “{target}” (ref. {ref}).", { target: n.target, ref: n.ref }),
        t("Decision: {decision}", { decision: t(NOTIFIER_DECISION[n.decision]) }),
        t("This decision was taken by a person, without automated means."),
        [t("If you disagree:"), `- ${t("Internal complaint: within 6 months, free of charge, at {link}", { link: n.appealLink })}`, `- ${t(REDRESS_OUT_OF_COURT)}`, `- ${t(REDRESS_COURTS)}`].join("\n"),
        t("How we handle reports: {link}", { link: `${home}/dsa` }),
      ].join("\n\n"),
    };
  },

  statement: (to: string, s: {
    ref: string; decision: DsaDecision; target: string; ground: DecisionGround; clause: string; facts: string; fromNotice: boolean; appealLink: string;
  }, home: string, locale: Locale = "en"): Mail => {
    const t = translator(locale);
    return {
      to,
      kind: "DSA_STATEMENT",
      subject: t("Moderation decision: statement of reasons (ref. {ref})", { ref: s.ref }),
      text: [
        t("Hello,"),
        t("We took a moderation decision that concerns you. Here are its reasons (article 17 of the Digital Services Act)."),
        [t("Decision: {decision}", { decision: t(AFFECTED_DECISION[s.decision]) }), t("Content concerned: {target}", { target: s.target })].join("\n"),
        [t("Facts and circumstances: {facts}", { facts: s.facts }), s.fromNotice ? t("The decision follows a report sent to us by a third party.") : t("The decision follows a review by our moderators.")].join("\n"),
        s.ground === "ILLEGAL" ? t("Ground: the content is illegal under {clause}.", { clause: s.clause }) : t("Ground: the content breaks our terms: {clause}.", { clause: s.clause }),
        t("Automated means: none. The content was not detected by automated means and the decision was taken by a person."),
        [
          t("How to contest it:"),
          `- ${t("Internal complaint: within 6 months, free of charge, at {link}", { link: s.appealLink })}`,
          `- ${t(REDRESS_OUT_OF_COURT)}`,
          `- ${t(REDRESS_COURTS)}`,
        ].join("\n"),
        t("How we handle reports: {link}", { link: `${home}/dsa` }),
      ].join("\n\n"),
    };
  },

  /** `PARTIAL`: reversed, but part of the content's current state comes from another decision (or could not be undone). */
  complaintDecided: (to: string, c: { ref: string; outcome: "UPHELD" | "REVERSED" | "PARTIAL"; note: string }, home: string, locale: Locale = "en"): Mail => {
    const t = translator(locale);
    return {
      to,
      kind: "DSA_COMPLAINT_DECIDED",
      subject: t("Outcome of your complaint (ref. {ref})", { ref: c.ref }),
      text: [
        t("Hello,"),
        t("A moderator reviewed your complaint about the decision ref. {ref}.", { ref: c.ref }),
        c.outcome === "UPHELD" ? t("Outcome: the decision is maintained.")
          : c.outcome === "REVERSED" ? t("Outcome: the decision is reversed.")
          : t("Outcome: the decision is reversed, but the current state of the content results from another decision or could not be restored."),
        t("Explanation: {note}", { note: c.note }),
        [t("If you still disagree:"), `- ${t(REDRESS_OUT_OF_COURT)}`, `- ${t(REDRESS_COURTS)}`].join("\n"),
        t("How we handle reports: {link}", { link: `${home}/dsa` }),
      ].join("\n\n"),
    };
  },
};
