//! E-mails of the Digital Services Act flows (`src/server/dsa-email.ts`): the acknowledgement of a notice (art. 16(4)),
//! the decision sent to the notifier (art. 16(5)), the statement of reasons sent to the person affected (art. 17) and the
//! outcome of an internal complaint (art. 20(5)). Plain text, in the recipient's language; no media URL, no date.

use platform::i18n::{t, translate};
use platform::{vars, Locale};
use serde::Deserialize;

use crate::Mail;

/// `NOTICE_REASON_LABEL`: the categories of illegal content, as the notifier picked them.
pub fn notice_reason_label(reason: &str) -> &'static str {
    match reason {
        "CHILD_SEXUAL_ABUSE" => "Child sexual abuse material",
        "NON_CONSENSUAL_INTIMATE" => "Intimate images shared without consent",
        "HATE_OR_VIOLENCE" => "Hate speech, threats or incitement to violence",
        "TERRORISM" => "Terrorist content",
        "INTELLECTUAL_PROPERTY" => "Copyright or trademark infringement",
        "PRIVACY" => "Privacy or image rights violation",
        "SCAM_OR_FRAUD" => "Scam, fraud or illegal sale",
        _ => "Other illegal content",
    }
}

/// `NOTIFIER_DECISION`: the decision, as told to the notifier.
fn notifier_decision(decision: &str) -> &'static str {
    match decision {
        "REMOVED" => "The content was removed.",
        "RESTRICTED" => "Access to the content was restricted.",
        "ACCOUNT_SUSPENDED" => "The account that published the content was suspended.",
        _ => "No action: we found neither illegal content nor a breach of our terms.",
    }
}

/// `AFFECTED_DECISION`: the decision, as told to the person it affects.
fn affected_decision(decision: &str) -> &'static str {
    match decision {
        "REMOVED" => "Your content was removed: nobody can see it any more.",
        "RESTRICTED" => "Your content was restricted: it is off sale and no longer shown in the catalogue.",
        "ACCOUNT_SUSPENDED" => "Your account was suspended: you can no longer sign in, and your collections are off sale.",
        _ => "No action.",
    }
}

const REDRESS_OUT_OF_COURT: &str = "Out-of-court settlement: you can turn to a dispute settlement body certified under article 21 of the Digital Services Act (list published by the European Commission).";
const REDRESS_COURTS: &str = "Courts: you can also bring the matter before the competent court at any time.";

fn mail(to: &str, kind: &str, subject: String, parts: Vec<String>) -> Mail {
    Mail { to: to.to_string(), kind: kind.to_string(), subject, text: parts.join("\n\n"), html: None }
}

fn handling(l: Locale, home: &str) -> String {
    translate(l, "How we handle reports: {link}", &vars! { "link" => format!("{home}/dsa") })
}

fn complaint_line(l: Locale, link: &str) -> String {
    format!("- {}", translate(l, "Internal complaint: within 6 months, free of charge, at {link}", &vars! { "link" => link }))
}

/// What the acknowledgement repeats of the notice.
#[derive(Debug, Clone, Deserialize)]
pub struct NoticeInfo {
    pub r#ref: String,
    pub target: String,
    pub location: String,
    pub reason: String,
}

/// `dsaMails.noticeReceived`.
pub fn notice_received(to: &str, n: &NoticeInfo, home: &str, l: Locale) -> Mail {
    mail(
        to,
        "DSA_NOTICE_RECEIVED",
        translate(l, "We received your report (ref. {ref})", &vars! { "ref" => &n.r#ref }),
        vec![
            t(l, "Hello,"),
            t(l, "We received your report of illegal content on OnlyCase. Here is what you sent us:"),
            [
                translate(l, "Reference: {ref}", &vars! { "ref" => &n.r#ref }),
                translate(l, "Content: {target}", &vars! { "target" => &n.target }),
                translate(l, "Location: {location}", &vars! { "location" => &n.location }),
                translate(l, "Reason: {reason}", &vars! { "reason" => t(l, notice_reason_label(&n.reason)) }),
            ]
            .join("\n"),
            t(l, "A moderator reviews it, without automated decision-making, and we will e-mail you the decision. You have nothing else to do."),
            handling(l, home),
        ],
    )
}

/// The decision told to the notifier.
#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct NoticeDecisionInfo {
    pub r#ref: String,
    pub target: String,
    pub decision: String,
    pub appeal_link: String,
}

/// `dsaMails.noticeDecided`.
pub fn notice_decided(to: &str, n: &NoticeDecisionInfo, home: &str, l: Locale) -> Mail {
    mail(
        to,
        "DSA_NOTICE_DECIDED",
        translate(l, "Decision on your report (ref. {ref})", &vars! { "ref" => &n.r#ref }),
        vec![
            t(l, "Hello,"),
            translate(l, "Our moderators reviewed your report about “{target}” (ref. {ref}).", &vars! { "target" => &n.target, "ref" => &n.r#ref }),
            translate(l, "Decision: {decision}", &vars! { "decision" => t(l, notifier_decision(&n.decision)) }),
            t(l, "This decision was taken by a person, without automated means."),
            [t(l, "If you disagree:"), complaint_line(l, &n.appeal_link), format!("- {}", t(l, REDRESS_OUT_OF_COURT)), format!("- {}", t(l, REDRESS_COURTS))].join("\n"),
            handling(l, home),
        ],
    )
}

/// A statement of reasons (art. 17).
#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct StatementInfo {
    pub r#ref: String,
    pub decision: String,
    pub target: String,
    /// `ILLEGAL` or `TERMS`.
    pub ground: String,
    pub clause: String,
    pub facts: String,
    pub from_notice: bool,
    pub appeal_link: String,
}

/// `dsaMails.statement`.
pub fn statement(to: &str, s: &StatementInfo, home: &str, l: Locale) -> Mail {
    let ground = if s.ground == "ILLEGAL" {
        translate(l, "Ground: the content is illegal under {clause}.", &vars! { "clause" => &s.clause })
    } else {
        translate(l, "Ground: the content breaks our terms: {clause}.", &vars! { "clause" => &s.clause })
    };
    let origin = if s.from_notice { "The decision follows a report sent to us by a third party." } else { "The decision follows a review by our moderators." };
    mail(
        to,
        "DSA_STATEMENT",
        translate(l, "Moderation decision: statement of reasons (ref. {ref})", &vars! { "ref" => &s.r#ref }),
        vec![
            t(l, "Hello,"),
            t(l, "We took a moderation decision that concerns you. Here are its reasons (article 17 of the Digital Services Act)."),
            [
                translate(l, "Decision: {decision}", &vars! { "decision" => t(l, affected_decision(&s.decision)) }),
                translate(l, "Content concerned: {target}", &vars! { "target" => &s.target }),
            ]
            .join("\n"),
            [translate(l, "Facts and circumstances: {facts}", &vars! { "facts" => &s.facts }), t(l, origin)].join("\n"),
            ground,
            t(l, "Automated means: none. The content was not detected by automated means and the decision was taken by a person."),
            [t(l, "How to contest it:"), complaint_line(l, &s.appeal_link), format!("- {}", t(l, REDRESS_OUT_OF_COURT)), format!("- {}", t(l, REDRESS_COURTS))].join("\n"),
            handling(l, home),
        ],
    )
}

/// The outcome of a complaint.
#[derive(Debug, Clone, Deserialize)]
pub struct ComplaintOutcome {
    pub r#ref: String,
    pub reversed: bool,
    pub note: String,
}

/// `dsaMails.complaintDecided`.
pub fn complaint_decided(to: &str, c: &ComplaintOutcome, home: &str, l: Locale) -> Mail {
    mail(
        to,
        "DSA_COMPLAINT_DECIDED",
        translate(l, "Outcome of your complaint (ref. {ref})", &vars! { "ref" => &c.r#ref }),
        vec![
            t(l, "Hello,"),
            translate(l, "A moderator reviewed your complaint about the decision ref. {ref}.", &vars! { "ref" => &c.r#ref }),
            t(l, if c.reversed { "Outcome: the decision is reversed." } else { "Outcome: the decision is maintained." }),
            translate(l, "Explanation: {note}", &vars! { "note" => &c.note }),
            [t(l, "If you still disagree:"), format!("- {}", t(l, REDRESS_OUT_OF_COURT)), format!("- {}", t(l, REDRESS_COURTS))].join("\n"),
            handling(l, home),
        ],
    )
}
