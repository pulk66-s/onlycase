/**
 * Golden vectors for the Rust port of the emails (rust/crates/mail), computed by the TypeScript code itself.
 * Run from the repository root: `TZ=Europe/Paris APP_URL=https://onlycase.fr npx tsx rust/tools/mail-golden.ts`
 * (rewrites rust/crates/mail/tests/golden.json). The Rust tests must give exactly the same strings.
 */
import { writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import type { Locale } from "../../src/i18n/config";
import { accessRequestedHtml, decisionPageHtml, esc, signAccessAction, verifyAccessAction, type RequestInfo } from "../../src/server/access-email";
import { BETA_WELCOME_SUBJECT, betaWelcomeHtml, betaWelcomeText } from "../../src/server/beta-welcome-email";
import { broadcastFooter, broadcastHtml, htmlToText, personalize, richText } from "../../src/server/broadcast-email";
import { dsaMails, receivedAtText } from "../../src/server/dsa-email";
import { mails, type Receipt } from "../../src/server/mail";
import type { ReviewAlert } from "../../src/server/review-alerts";

const LOCALES: Locale[] = ["en", "fr"];
const ms = (d: Date | null | undefined) => (d ? d.getTime() : null);

const requests: RequestInfo[] = [
  { email: "ana@x.fr", firstName: "Ana", lastName: "Martin", creator: false, message: null },
  { email: "a&b@x.fr", firstName: "<script>x</script>", lastName: "", username: "x_<b>", creator: true, message: "\"><img src=x onerror=alert(1)>\nsecond line 'quoted'", createdAt: new Date(Date.UTC(2026, 6, 14, 21, 59)) },
  { email: "zoe@x.fr", firstName: "Zoé", lastName: "Durand", username: "zoe", creator: false, message: "Salut !", createdAt: new Date(Date.UTC(2026, 0, 31, 23, 30)), referrer: "max_<b>" },
];
const linkSets = [
  { panel: "https://onlycase.fr/?admin=access", approve: null, reject: null },
  { panel: "https://onlycase.fr/?admin=access", approve: "https://onlycase.fr/api/access-requests/decide?t=a.b&x=1", reject: "https://onlycase.fr/api/access-requests/decide?t=c\"d" },
];

const seller = { name: "OnlyCase SAS", form: "SAS", capital: "1 000 €", registration: "RCS Paris 123", vat: "FR00123", address: "1 rue <Test>, 75001 Paris", email: "contact@onlycase.fr" };
const receipts: Receipt[] = [
  { invoiceId: "inv1", number: "OC-2026-000001", issuedAt: new Date(Date.UTC(2026, 9, 18, 12, 5)), waivedAt: new Date(Date.UTC(2026, 2, 29, 0, 30)), item: "Case Golden Hour ×1", quantity: 1, currency: "EUR", provider: "mock", totalCents: 299, netCents: 249, vatCents: 50, vatRateBps: 2000, seller },
  { invoiceId: "inv2", number: "OC-2026-000042", issuedAt: new Date(Date.UTC(2026, 11, 31, 23, 59)), waivedAt: null, item: "Case & <Bundle>", quantity: 10, currency: "EUR", provider: "card", totalCents: 1234567, netCents: 1170205, vatCents: 64362, vatRateBps: 550, seller },
  { invoiceId: "inv3", number: "OC-2027-000003", issuedAt: new Date(Date.UTC(2027, 3, 1, 0, 0)), waivedAt: null, item: "x", quantity: 2, currency: "EUR", provider: "mock", totalCents: 5, netCents: 4, vatCents: 1, vatRateBps: 2050, seller },
];

const templates: { name: string; locale: Locale | null; input: unknown; mail: unknown }[] = [];
const add = (name: string, locale: Locale | null, input: unknown, mail: unknown) => templates.push({ name, locale, input, mail });

for (const locale of LOCALES) {
  add("verify", locale, { to: "a@x.fr", link: "https://onlycase.fr/?verify=t1" }, mails.verify("a@x.fr", "https://onlycase.fr/?verify=t1", locale));
  add("reset", locale, { to: "a@x.fr", link: "https://onlycase.fr/?reset=t2" }, mails.reset("a@x.fr", "https://onlycase.fr/?reset=t2", locale));
  add("accessGranted", locale, { to: "a@x.fr", link: "https://onlycase.fr/?invite=t3" }, mails.accessGranted("a@x.fr", "https://onlycase.fr/?invite=t3", locale));
  add("accessApproved", locale, { to: "a@x.fr", firstName: "Ana", link: "https://onlycase.fr/?invite=t4" }, mails.accessApproved("a@x.fr", "Ana", "https://onlycase.fr/?invite=t4", locale));
  add("accessRejected", locale, { to: "a@x.fr", firstName: "Ana" }, mails.accessRejected("a@x.fr", "Ana", locale));
  for (const req of requests) {
    for (const links of linkSets) {
      add("accessRequested", locale, { to: "boss@x.fr", req: { ...req, createdAt: ms(req.createdAt) }, links }, mails.accessRequested("boss@x.fr", req, links, locale));
    }
  }
  for (const files of [[], ["a.png", "notes.zip"]]) {
    const req = { title: "Dark <mode>", description: "Please\nadd it", author: "ana", files };
    add("featureRequested", locale, { to: "boss@x.fr", req, link: "https://onlycase.fr/?beta=features" }, mails.featureRequested("boss@x.fr", req, "https://onlycase.fr/?beta=features", locale));
  }
  // Comments are quoted up to 500 UTF-16 units: the long one cuts an emoji in half, like String.prototype.slice.
  for (const [body, reply] of [["Yes <please>!\nTwo lines", false], ["Short", true], [`${"a".repeat(499)}😀 and more`, false], ["b".repeat(500), true]] as const) {
    const c = { title: "Dark <mode>", author: "ana_b", body, reply };
    add("featureCommented", locale, { to: "a@x.fr", c, link: "https://onlycase.fr/#feature=r1" }, mails.featureCommented("a@x.fr", c, "https://onlycase.fr/#feature=r1", locale));
  }
  for (const status of ["SUBMITTED", "ACCEPTED", "IN_PROGRESS", "TESTING", "SHIPPED", "REJECTED"] as const) {
    for (const response of [null, "Planned for <December>\nsecond line"]) {
      const c = { title: "Dark mode", status, response };
      add("featureStatusChanged", locale, { to: "a@x.fr", c, link: "https://onlycase.fr/#feature=r1" }, mails.featureStatusChanged("a@x.fr", c, "https://onlycase.fr/#feature=r1", locale));
    }
  }
  for (const until of [new Date(Date.UTC(2026, 9, 18, 12)), new Date(Date.UTC(2026, 11, 31, 23, 30)), new Date(Date.UTC(2027, 6, 1, 22, 15))]) {
    add("selfExclusion", locale, { to: "a@x.fr", until: ms(until) }, mails.selfExclusion("a@x.fr", until, locale));
  }
  for (const r of receipts) {
    add("receipt", locale, { to: "a@x.fr", receipt: { ...r, issuedAt: ms(r.issuedAt), waivedAt: ms(r.waivedAt) } }, mails.receipt("a@x.fr", r, locale));
  }
  for (const a of [
    { level: "NEAR_LIMIT" as const, spentCents: 8500, limitCents: 10000 },
    { level: "LIMIT_REACHED" as const, spentCents: 123456, limitCents: 100000 },
    { level: "HIGH_SPEND" as const, spentCents: 10000, limitCents: null },
  ]) {
    add("spendAlert", locale, { to: "a@x.fr", alert: a }, mails.spendAlert("a@x.fr", a, locale));
  }
  // New sign-in alert: summer and winter time in Paris, a known and an unknown device, with and without the code step.
  for (const a of [
    { at: new Date(Date.UTC(2026, 6, 1, 12, 5)), browser: "Firefox", os: "Linux", method: "password" as const, twoFactor: false },
    { at: new Date(Date.UTC(2026, 11, 31, 23, 30)), browser: null, os: null, method: "google" as const, twoFactor: true },
  ]) {
    add("loginAlert", locale, { to: "a@x.fr", alert: { ...a, at: ms(a.at) } }, mails.loginAlert("a@x.fr", a, locale));
  }
  for (const c of [
    { reference: "sub_1", plan: "Weekly fan", creator: "Léa", credits: 2, free: false, receivedAt: new Date(Date.UTC(2026, 11, 7, 18, 5)), effectiveAt: new Date(Date.UTC(2026, 11, 14, 18, 0)), immediate: false },
    { reference: "sub_2", plan: "Daily gift", creator: "Bob", credits: 1, free: true, receivedAt: new Date(Date.UTC(2026, 11, 31, 23, 30)), effectiveAt: new Date(Date.UTC(2027, 0, 1, 23, 30)), immediate: false },
    { reference: "sub_3", plan: "Pending", creator: "Léa", credits: 0, free: false, receivedAt: new Date(Date.UTC(2026, 6, 1, 9, 0)), effectiveAt: new Date(Date.UTC(2026, 6, 1, 9, 0)), immediate: true },
  ]) {
    add("subscriptionCancelled", locale, { to: "a@x.fr", cancellation: { ...c, receivedAt: ms(c.receivedAt), effectiveAt: ms(c.effectiveAt) } }, mails.subscriptionCancelled("a@x.fr", c, locale));
  }
  for (const msg of [
    { subject: "Hi {username}", body: "Hello {username}, see https://onlycase.fr/news.\nBye {username}!" },
    { subject: "<News> & co", body: '<b>"Hi"</b> https://a.fr/x?y=1&z=2.\n(see http://b.fr/«x»)', html: false },
    { subject: "News {username}", body: '<html><head><style>p{color:red}</style></head><body><div style="display:none">preheader</div><!-- c --><p>Bonjour {username} &amp; merci &#233;&#xe9;&laquo;&unknown;</p><a href="https://onlycase.fr/aide">Le guide</a><ul><li>one</li><li>two</li></ul><br/>  x   y  </body></html>', html: true },
  ]) {
    const to = { email: "u@x.fr", username: "a<li>ce" };
    add("broadcast", locale, { to, msg }, mails.broadcast(to, msg, locale));
  }
  // DSA (src/server/dsa-email.ts): every reason, decision and ground, with values that look like placeholders.
  const home = "https://onlycase.fr";
  for (const reason of ["CHILD_SEXUAL_ABUSE", "PRIVACY", "OTHER_ILLEGAL"] as const) {
    const n = { ref: "n1", reason, receivedAt: receivedAtText(new Date(Date.UTC(2026, 11, 1, 9, 35, 42))) };
    add("dsaNoticeReceived", locale, { to: "ana@x.fr", n, home }, dsaMails.noticeReceived("ana@x.fr", n, home, locale));
  }
  for (const decision of ["NO_ACTION", "REMOVED", "RESTRICTED", "ACCOUNT_SUSPENDED"] as const) {
    const n = { ref: "n2", target: "@luna", decision, appealLink: "https://onlycase.fr/dsa/complaint?n=n2&t=tok" };
    add("dsaNoticeDecided", locale, { to: "ana@x.fr", n, home }, dsaMails.noticeDecided("ana@x.fr", n, home, locale));
  }
  for (const [decision, ground, fromNotice] of [["REMOVED", "ILLEGAL", true], ["RESTRICTED", "TERMS", false], ["ACCOUNT_SUSPENDED", "TERMS", true]] as const) {
    const st = { ref: "s1", decision, target: "Golden Hour", ground, clause: "Civil Code, art. 9 {x}", facts: "Line one\nline two", fromNotice, appealLink: "https://onlycase.fr/dsa/complaint?s=s1&t=tok" };
    add("dsaStatement", locale, { to: "luna@x.fr", s: st, home }, dsaMails.statement("luna@x.fr", st, home, locale));
  }
  for (const outcome of ["UPHELD", "REVERSED", "PARTIAL"] as const) {
    const c = { ref: "s1", outcome, note: "Rights {confirmed}." };
    add("dsaComplaintDecided", locale, { to: "luna@x.fr", c, home }, dsaMails.complaintDecided("luna@x.fr", c, home, locale));
  }
}
/** A moderation alert described as data, so the Rust side can rebuild the same closures. */
type Line = null | { raw: string } | { key: string; vars?: Record<string, string | number> };
type AlertSpec = { kind: ReviewAlert["kind"]; section: ReviewAlert["section"]; subject: { key: string; vars?: Record<string, string | number> }; lines: Line[] };
const alerts: AlertSpec[] = [
  {
    kind: "FEEDBACK_RECEIVED", section: "feedback", subject: { key: "Bug report from @{user}", vars: { user: "jeanne" } },
    lines: [{ raw: "« It breaks »" }, { raw: "" }, { key: "Page: {page}", vars: { page: "explore" } }, null],
  },
  {
    kind: "PHOTO_REPORTED", section: "reports", subject: { key: "Urgent photo report: {photo}", vars: { photo: "Sunset" } },
    lines: [
      { key: "@{user} reported photo #{number} \"{photo}\" ({series}).", vars: { user: "fan", number: 3, photo: "Sunset", series: "Golden Hour" } },
      { key: "Reason: {reason}", vars: { reason: "Illegal content" } },
      { key: "The photo is hidden until you review it." },
    ],
  },
  {
    kind: "NOTICE_RECEIVED", section: "notices", subject: { key: "Urgent notice of illegal content: {target}", vars: { target: "@luna" } },
    lines: [{ key: "A notice of illegal content was received about {target}.", vars: { target: "@luna" } }, { key: "Reason: {reason}", vars: { reason: "Terrorist content" } }, { raw: "« x »" }],
  },
  {
    kind: "COMPLAINT_RECEIVED", section: "complaints", subject: { key: "Complaint against a moderation decision: {target}", vars: { target: "@luna" } },
    lines: [{ key: "The notifier contests the decision about {target}.", vars: { target: "@luna" } }, { raw: "« y »" }],
  },
  {
    kind: "SERIES_REPORTED", section: "collections", subject: { key: "Collection reported: {series}", vars: { series: "Golden Hour" } },
    lines: [
      { key: "@{user} reported the collection \"{series}\" by @{handle}.", vars: { user: "fan", series: "Golden Hour", handle: "lea" } },
      { key: "Reason: {reason}", vars: { reason: "Stolen or copyrighted image" } },
      null,
    ],
  },
];
for (const locale of LOCALES) {
  for (const a of alerts) {
    const alert: ReviewAlert = {
      kind: a.kind,
      section: a.section,
      subject: (t) => t(a.subject.key, a.subject.vars),
      lines: (t) => a.lines.map((l) => (l === null ? null : "raw" in l ? l.raw : t(l.key, l.vars))),
    };
    add("toReview", locale, { to: "boss@x.fr", alert: a, link: `https://onlycase.fr/#admin=${a.section}` }, mails.toReview("boss@x.fr", alert, `https://onlycase.fr/#admin=${a.section}`, locale));
  }
}
add("betaWelcome", null, { to: "a@x.fr" }, mails.betaWelcome("a@x.fr"));

const htmls = [
  "<p>a</p><p>b</p>",
  '<a href="https://x.fr">https://x.fr</a> <a href="https://x.fr/long">x.fr</a> <a href="https://y.fr"><b>Go</b></a> <a href="https://z.fr"> </a>',
  '<HEAD><TITLE>t</TITLE></HEAD><SCRIPT>bad()</SCRIPT><span style="DISPLAY : none">hidden</span>Text&nbsp;&rsquo;&hellip;&#x1F600;&#65;&AMP;',
  "line1\n\n\n\nline2<br>line3<BR />  \t spaced \t  <h2>T</h2><table><tr><td>c</td></tr></table>",
  "<div>a<div style=\"display:none\">x</div>b</div>&lt;tag&gt; &quot;q&quot; &apos;",
];
const texts = ["plain", "https://a.fr/x.", "<b>x</b> & 'y'", "a http://b.fr/c?d=1&e=2) end\nnext https://c.fr/«q»!", "no link http:// here", "https://a.fr/x,https://b.fr"];

const tokens = [];
process.env.EMAIL_ACTION_SECRET = "golden-secret";
for (const [id, action, now] of [["req1", "approve", 1_000], ["clé \"x\"", "reject", 1_700_000_000_123]] as const) {
  tokens.push({ secret: "golden-secret", id, action, now, token: signAccessAction(id, action, now) });
}
const verifications = [];
const good = signAccessAction("req1", "approve", 1_000)!;
const [payload, sig] = good.split(".");
const forged = Buffer.from(JSON.stringify({ id: "req1", a: "reject", exp: 9e15 })).toString("base64url");
for (const [token, now] of [[good, 2_000], [good, 1_000 + 14 * 86_400_000], [good, 1_001 + 14 * 86_400_000], [`${forged}.${sig}`, 2_000], [`${payload}.${sig.slice(0, -2)}xx`, 2_000], ["garbage", 2_000], [`${good}.extra`, 2_000], ["", 2_000]] as const) {
  let result: unknown;
  try { result = verifyAccessAction(token, now); } catch (e) { result = { error: (e as { code?: string }).code ?? "THROW" }; }
  verifications.push({ secret: "golden-secret", token, now, result });
}

const decisionPages = [];
for (const locale of LOCALES) {
  decisionPages.push({ locale, body: { title: "Accept this request?", info: { ...requests[1], createdAt: ms(requests[1].createdAt) }, form: { token: "t<1>", action: "approve" }, home: "https://onlycase.fr/?admin" }, html: decisionPageHtml(locale, { title: "Accept this request?", info: requests[1], form: { token: "t<1>", action: "approve" }, home: "https://onlycase.fr/?admin" }) });
  decisionPages.push({ locale, body: { title: "Done", note: "Already <decided>", home: "https://onlycase.fr/?admin" }, html: decisionPageHtml(locale, { title: "Done", note: "Already <decided>", home: "https://onlycase.fr/?admin" }) });
  decisionPages.push({ locale, body: { title: "Decline?", info: { ...requests[0], createdAt: null }, form: { token: "t2", action: "reject" }, home: "h" }, html: decisionPageHtml(locale, { title: "Decline?", info: requests[0], form: { token: "t2", action: "reject" }, home: "h" }) });
}

const out = fileURLToPath(new URL("../crates/mail/tests/golden.json", import.meta.url));
writeFileSync(out, JSON.stringify({
  appUrl: process.env.APP_URL, tz: process.env.TZ,
  templates,
  betaWelcome: { subject: BETA_WELCOME_SUBJECT, text: betaWelcomeText("http://localhost:3000"), html: betaWelcomeHtml("http://localhost:3000") },
  htmlToText: htmls.map((html) => ({ html, text: htmlToText(html) })),
  richText: texts.map((text) => ({ text, html: richText(text) })),
  esc: texts.map((text) => ({ text, escaped: esc(text) })),
  personalize: [{ text: "{username}{username} {user}", username: "$&bob", out: personalize("{username}{username} {user}", { username: "$&bob" }) }],
  footers: LOCALES.map((locale) => ({ locale, footer: broadcastFooter(locale, "https://onlycase.fr"), html: broadcastHtml("S <x>", "Body https://a.fr/b.", locale, "https://onlycase.fr") })),
  accessHtml: LOCALES.flatMap((locale) => linkSets.map((links) => ({ locale, req: { ...requests[1], createdAt: ms(requests[1].createdAt) }, links, html: accessRequestedHtml(requests[1], links, locale) }))),
  tokens, verifications, decisionPages,
}, null, 1) + "\n");
console.log(`wrote ${out}: ${templates.length} templates`);
