/**
 * Golden vectors for the Rust `platform` crate, computed by the TypeScript code itself.
 * Run from the repository root: `npx tsx rust/tools/platform-golden.ts` (rewrites rust/crates/platform/tests/golden.json).
 */
import { readFileSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { RequestCookies } from "next/dist/compiled/@edge-runtime/cookies";
import { interpolate, type Vars } from "../../src/i18n/config";
import { localeOfRequest } from "../../src/i18n/request";
import { translate } from "../../src/i18n/translate";
import { AppError, type ErrorCode } from "../../src/server/errors";
import { listParams, queryOf } from "../../src/server/list-query";
import { assertStrongPassword, hashPassword } from "../../src/server/password";
import { clientIp, ipBucket } from "../../src/server/ratelimit";

const errorsSource = readFileSync(fileURLToPath(new URL("../../src/server/errors.ts", import.meta.url)), "utf8");
const statusBlock = errorsSource.slice(errorsSource.indexOf("const STATUS"));
const codes = [...statusBlock.matchAll(/^\s+([A-Z_]+): \d+,$/gm)].map((m) => m[1] as ErrorCode);
const statuses = codes.map((code) => {
  const e = new AppError(code);
  return { code, status: e.status, message: e.message };
});

const interpolations: { text: string; vars: Vars | null; out: string }[] = [];
for (const [text, vars] of [
  ["Limit is {max} €.", { max: 500 }],
  ["{a}{b}{a}", { a: "x", b: 2 }],
  ["Keep {unknown} as is", { other: 1 }],
  ["No vars {here}", null],
  ["Empty vars {here}", {}],
  ["{ spaced } {} {a-b} {a_b} {é}", { a_b: "ok", "a-b": "no", é: "no" }],
  ["{{double}}", { double: "D" }],
  ["{n} photos, {n} again", { n: 0 }],
  ["Decimal {x}", { x: 2.5 }],
  ["Unclosed {n", { n: 1 }],
  ["", { a: 1 }],
] as [string, Vars | null][]) {
  interpolations.push({ text, vars, out: interpolate(text, vars ?? undefined) });
}

const translationKeys: [string, Vars | undefined][] = [
  ["Sign in to continue.", undefined],
  ["NOT_FOUND", undefined],
  ["AGE_NOT_VERIFIED", undefined],
  ["Origin not allowed", undefined],
  ["Too many attempts. Try again in a few minutes.", undefined],
  ["This feature is temporarily unavailable.", undefined],
  ["Password must be at least 10 characters long.", undefined],
  ["Purchase is {status}", { status: "FAILED" }],
  ["Ask for between 1 € and {max} €.", { max: 1000 }],
  ["Explain why you need this budget ({min} to {max} characters).", { min: 10, max: 500 }],
  ["A key nobody translated", undefined],
  ["A key nobody translated with {x}", { x: 3 }],
  ["", undefined],
];
const translations = translationKeys.flatMap(([key, vars]) =>
  (["en", "fr"] as const).map((locale) => ({ locale, key, vars: vars ?? null, out: translate(locale, key, vars) })),
);

const cookieHeaders = [
  null, "", "oc_locale=fr", "oc_locale=en", "oc_locale=de", "oc_locale=frx", "oc_locale=", "a=1; oc_locale=fr",
  "a=1;oc_locale=fr", "a=1;   oc_locale=fr", "a=1;\toc_locale=fr", " oc_locale=fr", "xoc_locale=fr", "a=1; xoc_locale=fr",
  "oc_locale=;oc_locale=fr", "oc_locale=de; oc_locale=fr", "a=oc_locale=fr", "oc_locale=fr_FR", "oc_locale=fr-FR",
  "a=1;; oc_locale=fr", "OC_LOCALE=fr", "oc_locale=FR",
];
const locales = cookieHeaders.map((cookie) => ({
  cookie,
  out: localeOfRequest(new Request("http://x.test/", { headers: cookie === null ? {} : { cookie } })),
}));

/** `Accept-Language` without a usable cookie (q-values, regions, wildcards, malformed q, signed-in members), and with one. */
const acceptHeaders = [
  "fr", "fr-FR", "fr-CH, fr;q=0.9, en;q=0.8", "en-US,en;q=0.9,fr;q=0.8", "de-DE, fr;q=0.5", "de, es", "*", "fr;q=0",
  "en;q=0.5, fr;q=0.6", "en;q=0.5, fr;q=0.5", "fr;q=1.2.3, en", "fr;q=abc, en;q=0.9", "FR-be", " fr ; q = 0.7 , de", "",
  "es-ES,es;q=0.9,fr;q=0.8", "fr;level=1;q=0.4, en;q=0.3", "zz, ,fr",
];
const acceptLanguages = [
  ...acceptHeaders.map((accept) => [null, accept] as const),
  ...(["oc_locale=en", "oc_locale=de", "oc_session=x", "a=1; oc_session=x", "oc_session=", "xoc_session=x"] as const).map((cookie) => [cookie, "fr"] as const),
].map(([cookie, accept]) => ({
  cookie,
  accept,
  out: localeOfRequest(new Request("http://x.test/", { headers: { ...(cookie === null ? {} : { cookie }), "accept-language": accept } })),
}));

const cookieParses = [
  "oc_session=abc", "a=1; oc_session=abc", "oc_session=first; oc_session=second", "oc_session=", "oc_session",
  "oc_session=a%20b", "oc_session=%E2%82%AC", "oc_session=%E2%82", "oc_session=ok; oc_session=%ZZ", "a=1;oc_session=x",
  "a=1;  oc_session=x", " oc_session=x", "\toc_session=x", "oc_session=x=y", "oc_session = x", "other=1",
].map((cookie) => {
  const c = new RequestCookies(new Headers({ cookie })).get("oc_session");
  return { cookie, value: c ? c.value : null };
});

const textInputs = ["  hello  ", "  tab\t\n", "﻿bom﻿", "\u0085nel\u0085", "᠎mongolian᠎", "​zero​",
  " line ", "　ideo　", "", "   ", "😀😀😀", "é😀a", "a b "];
const texts = textInputs.map((s) => ({
  s,
  trim: s.trim(),
  length: s.length,
  slices: [0, 1, 2, 3, 4, 5, 100].map((n) => ({ n, out: s.slice(0, n) })).filter((x) => !/[\ud800-\udbff]$/.test(x.out)),
}));

const numberInputs = ["12", " 12 ", "", "  ", "1e2", "1.5", ".5", "5.", "+5", "-5", "-0", "0x1F", "0X1f", "-0x10", "0x", "0b101", "0o17",
  "Infinity", "-Infinity", "+Infinity", "inf", "nan", "NaN", "1_000", "1,5", "abc", "1e", "e5", ".", "1.e1", "1e1000", "00012",
  "\n7\t", "0xFFFFFFFFFFFFFFFFFF", "1.2.3", "--1"];
const numbers = numberInputs.map((s) => {
  const n = Number(s);
  return { s, n: Number.isNaN(n) ? "NaN" : n === Infinity ? "Infinity" : n === -Infinity ? "-Infinity" : Object.is(n, -0) ? "-0" : n };
});

const listQueries = [
  "", "?q=hello", `?q=${"x".repeat(100)}`, `?q=${"x".repeat(101)}`, "?page=2", "?page=0", "?page=1.5", "?page=abc", "?page=", "?page=%201%20",
  "?pageSize=5", "?pageSize=4", "?pageSize=100", "?pageSize=101", "?order=asc", "?order=desc", "?order=up", "?from=2026-10-18",
  "?to=2026-10-18T12:30:00Z", "?from=nope", "?page=2&page=", "?page=2&page=3", "?q=&page=3", "?page=0x10", "?page=1e1",
  "?unknown=1&q=x",
];
const lists = listQueries.map((query) => {
  const r = listParams.safeParse(queryOf(new Request(`http://x.test/list${query}`)));
  if (!r.success) return { query, ok: false, parsed: null };
  const d = r.data;
  return { query, ok: true, parsed: { q: d.q ?? null, page: d.page ?? null, pageSize: d.pageSize ?? null, order: d.order ?? null,
    from: d.from?.toISOString() ?? null, to: d.to?.toISOString() ?? null } };
});

const strong: { password: string; email: string; error: string | null }[] = [];
for (const [password, email] of [
  ["short", "a@b.c"], ["exactly10!", "someone@x.test"], ["x".repeat(128), "someone@x.test"], ["x".repeat(129), "someone@x.test"],
  ["my-hugo-password", "hugo@x.test"], ["my-HUGO-password", "Hugo@x.test"], ["my-bob-password", "bob@x.test"],
  ["contains-someone-here", "someone@x.test"], ["😀😀😀😀😀", "a@b.c"], ["😀😀😀😀a", "a@b.c"], ["no-at-sign-local", "nosign"],
  ["password-with-nosign", "nosign"],
]) {
  try {
    assertStrongPassword(password, email);
    strong.push({ password, email, error: null });
  } catch (e) {
    strong.push({ password, email, error: (e as AppError).template });
  }
}


const ipHeaders: Record<string, string>[] = [
  {}, { "x-forwarded-for": "1.1.1.1" }, { "x-forwarded-for": "6.6.6.6, 2.2.2.2" }, { "x-forwarded-for": "6.6.6.6,  3.3.3.3  " },
  { "x-forwarded-for": "4.4.4.4, " }, { "x-forwarded-for": "", "x-real-ip": "5.5.5.5" }, { "x-real-ip": " 7.7.7.7 " },
  { "x-real-ip": "  " }, { "x-forwarded-for": " ", "x-real-ip": "8.8.8.8" },
];
const ips = ipHeaders.map((headers) => ({ headers, out: clientIp(new Request("http://x.test/", { headers })) }));

/** Rate-limit buckets: IPv6 cut to its /64, IPv4-mapped to IPv4, anything else as it is. */
const ipBuckets = [
  "203.0.113.7", "local", "", "2001:db8:1:2::1", "2001:DB8:1:2:ffff:ffff:ffff:ffff", "2001:0db8:0001:0002:0:0:0:0", "2001:db8:1:2::1%eth0",
  "2001:db8:1:2:0:0:1.2.3.4", "::1", "::", "fe80::", "1::", "1:2:3:4:5:6:7::", "::ffff:203.0.113.7", "::FFFF:cb00:7107", "::1.2.3.4",
  "1:2:3:4:5:6:1.2.3.4", "1::2::3", "1:2:3", "12345::", "::1.2.3.256", "::1.2.3.04", "1:2:3:4:5:6:7:8:9", "::1:2:3:4:5:6:7:8", "[::1]",
  ":::", "::::", ":1:2:3:4:5:6:7", "1:2:3:4:5:6:7:", ":1.2.3.4", "g::1", "1:2:3:4:5:6:7:1.2.3.4", "fe80::1%", "%eth0", "::ffff:0:1.2.3.4",
  "2001:db8::1.2.3.4.5", "2001:db8::1..2.3", "a:b:c:d:e:f:a:b",
].map((ip) => ({ ip, out: ipBucket(ip) }));

const urlInputs = ["https://onlycase.fr", "https://onlycase.fr:443", "http://onlycase.fr:443", "http://localhost:3000", "HTTPS://OnlyCase.FR/x",
  "null", "", "not a url", "mailto:a@b.c", "http://[::1]:8080", "https://user:pw@host.test:8443/p?q", "file:///tmp/x"];
const hosts = urlInputs.map((url) => {
  try {
    return { url, host: new URL(url).host };
  } catch {
    return { url, host: null };
  }
});

const numberStrings = [0, -0, 1, -1, 2.5, 0.1 + 0.2, 1e21, 1.5e21, 123456789012345680000, 1e-6, 1e-7, 1.5e-7, 100, 2 ** 53, 0.000001234, NaN, Infinity, -Infinity, 5e-324]
  .map((n) => ({ n: Number.isFinite(n) ? n : String(n), s: String(n) }));

async function main() {
const passwords = [];
for (const password of ["onlycase-dev", "correct horse battery staple", "pâssword-ünicode-😀", ""]) {
  passwords.push({ password, hash: await hashPassword(password) });
}
const out = fileURLToPath(new URL("../crates/platform/tests/golden.json", import.meta.url));
writeFileSync(out, JSON.stringify({ statuses, interpolations, translations, locales, acceptLanguages, cookieParses, texts, numbers, lists, strong, passwords, ips, hosts, numberStrings, ipBuckets }, null, 1) + "\n");
console.log(`wrote ${out}: ${statuses.length} codes, ${translations.length} translations, ${passwords.length} Node password hashes`);
}
void main();
