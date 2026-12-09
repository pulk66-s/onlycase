//! Every email template (the `mails` object of `src/server/mail.ts`), in the recipient's language.

use chrono::NaiveDateTime;
use platform::i18n::{plural, t, translate};
use platform::{vars, Locale, Platform};

use crate::access_email::{access_requested_html, esc, AccessLinks, RequestInfo};
use crate::beta_welcome_email::{beta_welcome_html, beta_welcome_text, BETA_WELCOME_SUBJECT};
use crate::broadcast_email::{broadcast_footer, broadcast_html, html_to_text, personalize};
use crate::intl::{date_long, date_time_long_short, hundredths, local_tz, money, style_of};
use crate::{app_url, Mail};

fn mail(to: &str, kind: &str, subject: String, text: String, html: Option<String>) -> Mail {
    Mail { to: to.to_string(), kind: kind.to_string(), subject, text, html }
}

/// The recipient of a broadcast.
#[derive(Debug, Clone, PartialEq, Eq, serde::Deserialize)]
pub struct BroadcastRecipient {
    pub email: String,
    pub username: String,
}

/// A broadcast message as written by the super admin.
#[derive(Debug, Clone, PartialEq, Eq, serde::Deserialize)]
pub struct BroadcastMessage {
    pub subject: String,
    pub body: String,
    #[serde(default)]
    pub html: Option<bool>,
}

/// `mails.broadcast`: `{username}` in the subject or body is replaced for each recipient. An HTML message is sent as
/// written (the username escaped since it lands in HTML), with a plain-text part made from it; a text message gets the
/// OnlyCase frame.
pub fn broadcast(p: &Platform, to: &BroadcastRecipient, msg: &BroadcastMessage, locale: Locale) -> Mail {
    let subject = personalize(&msg.subject, &to.username);
    let home = app_url(p);
    if msg.html == Some(true) {
        let html = personalize(&msg.body, &esc(&to.username));
        let text = format!("{}\n\n--\n{}", html_to_text(&html), broadcast_footer(locale, &home));
        return mail(&to.email, "BROADCAST", subject, text, Some(html));
    }
    let body = personalize(&msg.body, &to.username);
    let text = format!("{body}\n\n--\n{}", broadcast_footer(locale, &home));
    let html = broadcast_html(&subject, &body, locale, &home);
    mail(&to.email, "BROADCAST", subject, text, Some(html))
}

/// `mails.verify`: confirm the email address (link valid 24 hours).
pub fn verify(to: &str, link: &str, locale: Locale) -> Mail {
    mail(
        to,
        "VERIFY",
        t(locale, "Confirm your OnlyCase email address"),
        translate(locale, "Welcome to OnlyCase!\n\nConfirm your email address by opening this link (valid for 24 hours):\n{link}\n\nIf you didn't create an account, ignore this message.", &vars! { "link" => link }),
        None,
    )
}

/// `mails.accessGranted`.
pub fn access_granted(to: &str, link: &str, locale: Locale) -> Mail {
    mail(
        to,
        "ACCESS_GRANTED",
        t(locale, "Your OnlyCase beta access is ready"),
        translate(locale, "Good news: your request to join the OnlyCase beta has been approved.\n\nCreate your account with this email address here:\n{link}\n\nSee you soon!", &vars! { "link" => link }),
        None,
    )
}

/// `mails.accessRequested`: `links.approve`/`reject` are the signed one-click links (absent without a secret).
pub fn access_requested(to: &str, req: &RequestInfo, links: &AccessLinks, locale: Locale) -> Mail {
    let mut lines: Vec<String> = vec![translate(locale, "{name} ({email}) asked to join the beta.", &vars! { "name" => &req.full_name(), "email" => &req.email })];
    if req.creator {
        lines.push(t(locale, "They would like to publish collections as a creator."));
    }
    if let Some(r) = req.referrer.as_deref().filter(|r| !r.is_empty()) {
        lines.push(translate(locale, "Referred by @{username}.", &vars! { "username" => r }));
    }
    if let Some(m) = req.message.as_deref().filter(|m| !m.is_empty()) {
        lines.push(format!("\n« {m} »\n"));
    }
    if let (Some(a), Some(r)) = (links.approve.as_deref().filter(|s| !s.is_empty()), links.reject.as_deref().filter(|s| !s.is_empty())) {
        lines.push(format!("{}: {a}\n{}: {r}\n", t(locale, "Accept"), t(locale, "Decline")));
    }
    lines.push(translate(locale, "Approve or decline it in the moderation panel, \"Beta access\" tab:\n{link}", &vars! { "link" => &links.panel }));
    mail(
        to,
        "ACCESS_REQUESTED",
        translate(locale, "New OnlyCase beta access request: {name}", &vars! { "name" => &req.full_name() }),
        lines.into_iter().filter(|l| !l.is_empty()).collect::<Vec<_>>().join("\n"),
        Some(access_requested_html(req, links, locale)),
    )
}

/// A member's feature request, as the moderator's notification shows it.
#[derive(Debug, Clone, PartialEq, Eq, serde::Deserialize)]
pub struct FeatureRequestInfo {
    pub title: String,
    pub description: String,
    pub author: String,
    pub files: Vec<String>,
}

/// `mails.featureRequested`: attachments are listed, not attached (they stay behind the access checks).
pub fn feature_requested(to: &str, req: &FeatureRequestInfo, link: &str, locale: Locale) -> Mail {
    let mut lines = vec![translate(locale, "@{author} suggested a feature:", &vars! { "author" => &req.author }), format!("\n{}\n\n{}\n", req.title, req.description)];
    if !req.files.is_empty() {
        let files: Vec<String> = req.files.iter().map(|f| format!("- {f}")).collect();
        lines.push(format!("{}\n{}\n", t(locale, "Attachments:"), files.join("\n")));
    }
    lines.push(translate(locale, "Accept it, turn it down or update its progress on the board:\n{link}", &vars! { "link" => link }));
    mail(to, "FEATURE_REQUESTED", translate(locale, "New feature request: {title}", &vars! { "title" => &req.title }), lines.join("\n"), None)
}

/// How much of a comment the notification email quotes (UTF-16 code units, like `String.prototype.slice`).
pub const FEATURE_EXCERPT: usize = 500;

/// A new comment on a feature request, as its followers' notification shows it.
#[derive(Debug, Clone, PartialEq, Eq, serde::Deserialize)]
pub struct FeatureCommentInfo {
    pub title: String,
    pub author: String,
    pub body: String,
    pub reply: bool,
}

/// A feature request's new status (and the team's answer), as its followers' notification shows it.
#[derive(Debug, Clone, PartialEq, Eq, serde::Deserialize)]
pub struct FeatureStatusInfo {
    pub title: String,
    pub status: String,
    pub response: Option<String>,
}

/// `FEATURE_STATUS_LABEL`: same labels as the board (src/components/feature-requests.tsx).
pub fn feature_status_label(status: &str) -> &'static str {
    match status {
        "SUBMITTED" => "Waiting for review",
        "ACCEPTED" => "Accepted",
        "IN_PROGRESS" => "In development",
        "TESTING" => "Testing",
        "SHIPPED" => "Shipped",
        _ => "Rejected",
    }
}

/// `featureFollowFooter`.
fn feature_follow_footer(locale: Locale) -> String {
    t(
        locale,
        "You get this email because you follow this request (you suggested it, commented on it or voted for it). To stop, open it on the board and click “Unfollow”.",
    )
}

/// `body.slice(0, 500)` + "…" when longer. JS can cut a surrogate pair in half: the lone half becomes U+FFFD once the
/// email is encoded in UTF-8 (what Node sends), which is what `from_utf16_lossy` gives.
pub fn feature_excerpt(body: &str) -> String {
    let units: Vec<u16> = body.encode_utf16().collect();
    if units.len() > FEATURE_EXCERPT {
        format!("{}…", String::from_utf16_lossy(&units[..FEATURE_EXCERPT]))
    } else {
        body.to_string()
    }
}

/// `mails.featureCommented`: a new comment on a feature request the recipient follows (they suggested it, commented on
/// it or voted for it).
pub fn feature_commented(to: &str, c: &FeatureCommentInfo, link: &str, locale: Locale) -> Mail {
    let v = vars! { "author" => &c.author, "title" => &c.title };
    let intro = if c.reply {
        translate(locale, "@{author} replied in the discussion of the feature request “{title}”:", &v)
    } else {
        translate(locale, "@{author} commented on the feature request “{title}”:", &v)
    };
    let text = [
        intro,
        format!("\n« {} »\n", feature_excerpt(&c.body)),
        translate(locale, "Read the discussion and answer on the board:\n{link}", &vars! { "link" => link }),
        String::new(),
        feature_follow_footer(locale),
    ]
    .join("\n");
    mail(to, "FEATURE_COMMENTED", translate(locale, "New comment on “{title}”", &vars! { "title" => &c.title }), text, None)
}

/// `mails.featureStatusChanged`: a feature request the recipient follows was accepted, turned down, moved to another
/// step, or got a new answer from the team.
pub fn feature_status_changed(to: &str, c: &FeatureStatusInfo, link: &str, locale: Locale) -> Mail {
    let status = t(locale, feature_status_label(&c.status));
    let text = [
        translate(locale, "The feature request “{title}” is now: {status}.", &vars! { "title" => &c.title, "status" => &status }),
        match c.response.as_deref() {
            Some(r) if !r.is_empty() => format!("\n{}\n« {r} »\n", t(locale, "The team's answer:")),
            _ => String::new(),
        },
        translate(locale, "Follow it on the board:\n{link}", &vars! { "link" => link }),
        String::new(),
        feature_follow_footer(locale),
    ]
    .join("\n");
    mail(to, "FEATURE_STATUS_CHANGED", translate(locale, "Feature request update: {title}", &vars! { "title" => &c.title }), text, None)
}

/// `mails.toReview`: something new to moderate, with a link to its tab in the moderation panel. Null lines are left
/// out, then an empty line and the link.
pub fn to_review(to: &str, alert: &crate::review_alerts::ReviewAlert, link: &str, locale: Locale) -> Mail {
    let mut lines: Vec<String> = (alert.lines)(locale).into_iter().flatten().collect();
    lines.push(String::new());
    lines.push(translate(locale, "Review it in the moderation panel:\n{link}", &vars! { "link" => link }));
    mail(to, alert.kind, (alert.subject)(locale), lines.join("\n"), None)
}

/// `mails.reset`: password reset link (valid 1 hour).
pub fn reset(to: &str, link: &str, locale: Locale) -> Mail {
    mail(
        to,
        "RESET",
        t(locale, "Reset your OnlyCase password"),
        translate(locale, "You asked to change your password. Open this link (valid for 1 hour):\n{link}\n\nIf this wasn't you, ignore this message: your password is unchanged.", &vars! { "link" => link }),
        None,
    )
}

/// `mails.accessApproved`.
pub fn access_approved(to: &str, first_name: &str, link: &str, locale: Locale) -> Mail {
    mail(
        to,
        "ACCESS_APPROVED",
        t(locale, "Your OnlyCase beta access"),
        translate(
            locale,
            "Hello {name},\n\nYour request to join the OnlyCase beta has been approved. Create your account with this link (valid for 14 days):\n{link}\n\nDuring the beta, use the Feedback button in the app to tell us about any problem.",
            &vars! { "name" => first_name, "link" => link },
        ),
        None,
    )
}

/// `mails.betaWelcome`: sent once to every account created during the closed beta (French only).
pub fn beta_welcome(p: &Platform, to: &str) -> Mail {
    let home = app_url(p);
    mail(to, "BETA_WELCOME", BETA_WELCOME_SUBJECT.to_string(), beta_welcome_text(&home), Some(beta_welcome_html(&home)))
}

/// `mails.accessRejected`.
pub fn access_rejected(to: &str, first_name: &str, locale: Locale) -> Mail {
    mail(
        to,
        "ACCESS_REJECTED",
        t(locale, "Your OnlyCase beta request"),
        translate(
            locale,
            "Hello {name},\n\nThank you for your interest in OnlyCase. We can't open an account for you during this beta, which has a limited number of places. We'll let you know when OnlyCase opens more widely.",
            &vars! { "name" => first_name },
        ),
        None,
    )
}

/// `mails.selfExclusion`: the date is formatted in the server's time zone (`TZ`).
pub fn self_exclusion(p: &Platform, to: &str, until: &NaiveDateTime, locale: Locale) -> Mail {
    let date = date_long(style_of(locale), until, local_tz(&p.settings));
    mail(
        to,
        "SELF_EXCLUSION",
        t(locale, "Your self-exclusion is active"),
        translate(
            locale,
            "You excluded yourself from OnlyCase until {date}.\n\nUntil then you cannot buy or craft cases; this cannot be lifted early. You can still browse your collection.\n\nIf you need help: Joueurs Info Service, 09 74 75 13 13 (France, 7 days a week).",
            &vars! { "date" => date },
        ),
        None,
    )
}

/// The seller as printed on an invoice (`SellerSnapshot` of `src/server/invoices.ts`).
#[derive(Debug, Clone, PartialEq, Eq, serde::Serialize, serde::Deserialize)]
pub struct SellerSnapshot {
    pub name: String,
    pub form: String,
    pub capital: String,
    pub registration: String,
    pub vat: String,
    pub address: String,
    pub email: String,
}

/// What the receipt email shows of an invoice (`Receipt` of `src/server/mail.ts`).
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Receipt {
    pub invoice_id: String,
    pub number: String,
    pub issued_at: NaiveDateTime,
    pub waived_at: Option<NaiveDateTime>,
    pub item: String,
    pub quantity: i64,
    pub currency: String,
    pub provider: String,
    pub total_cents: i64,
    pub net_cents: i64,
    pub vat_cents: i64,
    pub vat_rate_bps: i64,
    pub seller: SellerSnapshot,
}

/// `mails.receipt`: the invoice on a durable medium (L.221-13), dates in the server's time zone (`TZ`).
pub fn receipt(p: &Platform, to: &str, r: &Receipt, locale: Locale) -> Mail {
    let style = style_of(locale);
    let tz = local_tz(&p.settings);
    let m = |c: i64| money(style, c, &r.currency);
    let home = app_url(p);
    let vars = vars! {
        "number" => &r.number,
        "date" => date_time_long_short(style, &r.issued_at, tz),
        "item" => &r.item,
        "quantity" => r.quantity,
        "net" => m(r.net_cents),
        "rate" => format!("{} %", hundredths(style, r.vat_rate_bps)),
        "vat" => m(r.vat_cents),
        "total" => m(r.total_cents),
        "provider" => &r.provider,
        "invoiceUrl" => format!("{home}/api/me/invoices/{}", r.invoice_id),
        "seller" => &r.seller.name,
        "address" => &r.seller.address,
        "contact" => &r.seller.email,
        "waiverDate" => date_time_long_short(style, r.waived_at.as_ref().unwrap_or(&r.issued_at), tz),
        "terms" => format!("{home}/legal/cgv"),
        "odds" => format!("{home}/legal/jeu-responsable"),
    };
    mail(
        to,
        "RECEIPT",
        translate(locale, "Your OnlyCase invoice {number}", &vars! { "number" => &r.number }),
        translate(
            locale,
            "Thank you for your purchase on OnlyCase.\n\nInvoice: {number}\nDate: {date}\nItem: {item}\nQuantity: {quantity}\nTotal excl. VAT: {net}\nVAT ({rate}): {vat}\nTotal paid (VAT included): {total}\nPayment: {provider}\n\nView, print or save your invoice as PDF: {invoiceUrl}\n\nSeller: {seller}, {address}. Contact: {contact}.\n\nImmediate delivery: your openings were dealt as soon as the payment was confirmed. As you requested, and as you acknowledged on {waiverDate}, you lose your right of withdrawal for this digital content once it is delivered.\nTerms of Sale: {terms}\n\nResults are random and have no monetary value; the odds are published at {odds}. Keep this email as your proof of purchase.",
            &vars,
        ),
        None,
    )
}

/// `SpendAlertLevel` of `src/lib/spend-alert.ts`.
#[derive(Debug, Clone, Copy, PartialEq, Eq, serde::Serialize, serde::Deserialize)]
#[serde(rename_all = "SCREAMING_SNAKE_CASE")]
pub enum SpendAlertLevel {
    NearLimit,
    LimitReached,
    HighSpend,
}

impl SpendAlertLevel {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::NearLimit => "NEAR_LIMIT",
            Self::LimitReached => "LIMIT_REACHED",
            Self::HighSpend => "HIGH_SPEND",
        }
    }

    pub fn parse(s: &str) -> Option<Self> {
        match s {
            "NEAR_LIMIT" => Some(Self::NearLimit),
            "LIMIT_REACHED" => Some(Self::LimitReached),
            "HIGH_SPEND" => Some(Self::HighSpend),
            _ => None,
        }
    }
}

/// Share of the weekly limit from which the user is warned (`NEAR_LIMIT_RATIO`).
pub const NEAR_LIMIT_RATIO: f64 = 0.8;
/// Without any personal limit, weekly spending from which the user is warned (`HIGH_SPEND_CENTS`).
pub const HIGH_SPEND_CENTS: i64 = 10_000;

/// `spendAlertLevel`: which alert, if any, applies to the spending of the last 7 days.
pub fn spend_alert_level(spent_cents: i64, limit_cents: Option<i64>) -> Option<SpendAlertLevel> {
    let Some(limit) = limit_cents else { return (spent_cents >= HIGH_SPEND_CENTS).then_some(SpendAlertLevel::HighSpend) };
    if limit <= 0 {
        return None; // paused: nothing can be spent
    }
    if spent_cents >= limit {
        return Some(SpendAlertLevel::LimitReached);
    }
    (spent_cents as f64 >= limit as f64 * NEAR_LIMIT_RATIO).then_some(SpendAlertLevel::NearLimit)
}

/// `mails.spendAlert`.
pub fn spend_alert(p: &Platform, to: &str, level: SpendAlertLevel, spent_cents: i64, limit_cents: Option<i64>, locale: Locale) -> Mail {
    let style = style_of(locale);
    let fmt = |c: i64| money(style, c, "EUR");
    let vars = vars! {
        "spent" => fmt(spent_cents),
        "limit" => limit_cents.map(fmt).unwrap_or_default(),
        "profile" => format!("{}/#limite", app_url(p)),
    };
    let help = translate(
        locale,
        "Spending more than planned? You can lower your limit, or exclude yourself for a while, from your profile: {profile}\nJoueurs Info Service: 09 74 75 13 13 (France, 7 days a week).",
        &vars,
    );
    let body = match level {
        SpendAlertLevel::NearLimit => translate(locale, "You have spent {spent} over the last 7 days, close to your weekly limit of {limit}.", &vars),
        SpendAlertLevel::LimitReached => translate(
            locale,
            "You have reached your weekly spending limit of {limit} ({spent} spent over the last 7 days). Purchases are paused until your spending falls back below it.",
            &vars,
        ),
        SpendAlertLevel::HighSpend => translate(locale, "You have spent {spent} over the last 7 days and you have not set a spending limit.", &vars),
    };
    mail(
        to,
        "SPEND_ALERT",
        t(locale, "Spending alert on OnlyCase"),
        format!("{body}\n\n{help}\n\n{}", t(locale, "You can turn these alerts off in your profile.")),
        None,
    )
}

/// What a new sign-in alert says about the sign-in (`mails.loginAlert`).
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct LoginAlertInfo {
    pub at: NaiveDateTime,
    pub browser: Option<String>,
    pub os: Option<String>,
    /// `"password"` or `"google"`.
    pub method: String,
    /// Completed by the two-factor code step.
    pub two_factor: bool,
}

/// `mails.loginAlert`: a sign-in from a device the account hasn't used for 90 days (flag loginAlerts). Plain text, no
/// tracking pixel; the date in Paris time, the browser and system, the method; never the address, not even part of it.
pub fn login_alert(p: &Platform, to: &str, a: &LoginAlertInfo, locale: Locale) -> Mail {
    let date = date_time_long_short(style_of(locale), &a.at, chrono_tz::Europe::Paris);
    let browser = a.browser.clone().unwrap_or_else(|| t(locale, "Unknown browser"));
    let os = a.os.clone().unwrap_or_else(|| t(locale, "unknown system"));
    let device = translate(locale, "{browser} on {os}", &vars! { "browser" => browser, "os" => os });
    let first = if a.method == "google" { t(locale, "Google account") } else { t(locale, "Email and password") };
    let method = if a.two_factor { translate(locale, "{method}, then a two-factor code", &vars! { "method" => first }) } else { first };
    mail(
        to,
        "LOGIN_ALERT",
        t(locale, "New sign-in to your OnlyCase account"),
        translate(
            locale,
            "Someone just signed in to your OnlyCase account from a device that hasn't been used on it in the last 90 days.\n\nDate: {date} (Paris time)\nDevice (approximate): {device}\nMethod: {method}\n\nIf it was you, there is nothing to do.\n\nIf it wasn't you, change your password right away with this link:\n{link}\nChanging it signs out every open session.",
            &vars! { "date" => date, "device" => device, "method" => method, "link" => format!("{}/?forgot=1", app_url(p)) },
        ),
        None,
    )
}

/// What a cancellation confirmation says (`mails.subscriptionCancelled`).
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct CancellationInfo {
    pub reference: String,
    pub plan: String,
    pub creator: String,
    pub credits: i64,
    pub free: bool,
    pub received_at: NaiveDateTime,
    pub effective_at: NaiveDateTime,
    /// A subscription never paid: it ended at once.
    pub immediate: bool,
}

/// `mails.subscriptionCancelled`: confirms a cancellation the member asked for (flag subscriptionCancellation, L.215-1-1 C.
/// conso): when it was received, the date it takes effect and its effects, on a durable medium. Dates and times in Paris time.
pub fn subscription_cancelled(p: &Platform, to: &str, c: &CancellationInfo, locale: Locale) -> Mail {
    let when = |d: &NaiveDateTime| date_time_long_short(style_of(locale), d, chrono_tz::Europe::Paris);
    let v = vars! {
        "plan" => c.plan.clone(), "creator" => c.creator.clone(), "received" => when(&c.received_at), "effective" => when(&c.effective_at),
        "reference" => c.reference.clone(), "link" => format!("{}/#abonnements", app_url(p)),
    };
    let effects = if c.immediate {
        t(locale, "Its first payment had not gone through: the subscription ended at once and nothing will be charged for it.")
    } else {
        let then = if c.free { t(locale, "No more free cases will be credited.") } else { t(locale, "You will not be charged for it any more.") };
        format!("{} {then}", t(locale, "Until then the subscription stays as it is; after that date it will not be renewed."))
    };
    let credits = if c.credits > 0 {
        plural(
            locale,
            c.credits,
            "The case already credited stays usable: {n} case left to open, whenever you like.",
            "The cases already credited stay usable: {n} cases left to open, whenever you like.",
            &vars! {},
        )
    } else {
        t(locale, "The cases already credited stay usable, and everything you opened stays in your collection.")
    };
    let mut lines = vec![
        translate(locale, "We received your cancellation of the subscription “{plan}” to {creator} on {received} (Paris time).", &v),
        String::new(),
        translate(locale, "Subscription reference: {reference}", &v),
        translate(locale, "Cancellation takes effect on: {effective} (Paris time)", &v),
        String::new(),
        effects,
        credits,
    ];
    if !c.immediate {
        lines.push(t(locale, "Changed your mind? You can resume the subscription from your profile until that date."));
    }
    lines.extend([String::new(), translate(locale, "See your subscriptions: {link}", &v), t(locale, "Keep this email: it confirms your cancellation.")]);
    mail(to, "SUBSCRIPTION_CANCELLED", translate(locale, "Cancellation of your subscription “{plan}” confirmed", &v), lines.join("\n"), None)
}
