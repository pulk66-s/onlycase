/**
 * Golden vectors for the identity crate, computed by the TypeScript / Next.js code itself.
 * Run from the repository root: `npx tsx rust/tools/identity-golden.ts` (rewrites rust/crates/identity/tests/golden.json).
 */
import { writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { stringifyCookie } from "next/dist/compiled/@edge-runtime/cookies";
import { z } from "zod";
import { normalizeEmail } from "../../src/server/accounts";

const loginEmail = z.string().email().max(254);
const registerEmail = z.string().email().max(254).or(z.literal(""));
const usernameRe = /^[a-zA-Z0-9_]{3,20}$/;

const emailInputs = [
  "fan@test.local", "Fan@Test.Local", "a@b.co", "a@b.c", "first.last@example.com", "first..last@example.com", ".lead@example.com",
  "trail.@example.com", "o'brien@example.ie", "plus+tag@example.com", "under_score@example.com", "dash-@example.com", "x@sub.domain.org",
  "x@-bad.com", "x@bad-.com", "x@123.com", "x@domain.c0m", "noat.example.com", "two@@example.com", "spa ce@example.com", "",
  "é@example.com", "x@exämple.com", "x@example.com ", " x@example.com", `${"a".repeat(245)}@test.local`, `${"a".repeat(244)}@test.local`,
  "UPPER@EXAMPLE.COM", "x@localhost", "x@a.b.cd", "#hash@example.com",
];
const emails = emailInputs.map((input) => ({ input, login: loginEmail.safeParse(input).success, register: registerEmail.safeParse(input).success }));

const normalized = ["  Fan@Test.Local ", " x@y.fr﻿", "ÉLODIE@Exemple.FR", "x@y.fr\n"].map((input) => ({ input, out: normalizeEmail(input) }));

const encodeInputs = ['{"state":"abc","verifier":"x-y_z","consent":true}', "fr", "a b+c/d?e=f&g", "é€😀", "!~*'()-_.", "", "%41"];
const encoded = encodeInputs.map((input) => ({ input, out: encodeURIComponent(input) }));

const usernameBase = (name: string | undefined, email: string) =>
  (name ?? email.split("@")[0]).toLowerCase().replace(/[^a-z0-9_]+/g, "").slice(0, 16) || "membre";
const baseInputs: [string | null, string][] = [
  ["New User", "newuser@test.local"], [null, "newuser@test.local"], ["Élodie Dupont", "e@x.fr"], ["日本語", "jp@x.fr"], [null, "...@x.fr"],
  ["A_very_long_name_that_goes_on", "x@x.fr"], ["MiXeD_Case 42", "m@x.fr"], ["", "fallback.local@x.fr"], ["İstanbul", "i@x.fr"],
];
const bases = baseInputs.map(([name, email]) => ({ name, email, out: usernameBase(name ?? undefined, email) }));

const usernames = ["fan", "ab", "a".repeat(20), "a".repeat(21), "no spaces", "under_score", "dash-no", "Ünï", "123"].map((input) => ({ input, valid: usernameRe.test(input) }));

const searchParamsInputs: Record<string, string>[] = [
  { client_id: "id.apps.googleusercontent.com", redirect_uri: "https://onlycase.fr/api/auth/google/callback", response_type: "code", scope: "openid email profile", state: "s_-x", code_challenge: "c", code_challenge_method: "S256", prompt: "select_account" },
  { code: "4/0Ab cd+ef", client_id: "x", client_secret: "y~z", redirect_uri: "http://localhost:3000/api/auth/google/callback", grant_type: "authorization_code", code_verifier: "é!*'()" },
];
const searchParams = searchParamsInputs.map((params) => ({ pairs: Object.entries(params), out: new URLSearchParams(params).toString() }));

const NOW = Date.UTC(2026, 9, 18, 12, 34, 56, 789);
type CookieIn = { name: string; value: string; path?: string; maxAge?: number; secure?: boolean; httpOnly?: boolean; sameSite?: "lax" };
const cookieInputs: CookieIn[] = [
  { name: "oc_oauth", value: '{"state":"abc","verifier":"def","consent":false}', path: "/api/auth/google", maxAge: 600, secure: false, httpOnly: true, sameSite: "lax" },
  { name: "oc_oauth", value: '{"state":"abc","verifier":"def","consent":true}', path: "/api/auth/google", maxAge: 600, secure: true, httpOnly: true, sameSite: "lax" },
  { name: "oc_oauth", value: "", path: "/api/auth/google", maxAge: 0 },
  { name: "oc_locale", value: "fr", path: "/", maxAge: 365 * 86_400, sameSite: "lax" },
];
const cookies = cookieInputs.map((c) => {
  // Next's normalizeCookie: a non-zero maxAge also sets expires (now + maxAge); the path defaults to "/".
  const normalized = { ...c, path: c.path ?? "/", ...(c.maxAge ? { expires: new Date(NOW + c.maxAge * 1000) } : {}) };
  return { input: c, nowMs: NOW, out: stringifyCookie(normalized) };
});

const pretty = { a: [], b: {}, c: [1, { d: "é\n ", e: null }], f: true, g: -0.5 };
const prettyJson = { value: pretty, out: JSON.stringify(pretty, null, 2) };

const out = fileURLToPath(new URL("../crates/identity/tests/golden.json", import.meta.url));
writeFileSync(out, JSON.stringify({ emails, normalized, encoded, bases, usernames, searchParams, cookies, prettyJson }, null, 1) + "\n");
console.log(`wrote ${out}`);
