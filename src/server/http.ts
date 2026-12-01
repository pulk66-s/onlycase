import { unstable_rethrow } from "next/navigation";
import { connection } from "next/server";
import { ZodError } from "zod";
import type { Locale } from "@/i18n/config";
import { localeOfRequest } from "@/i18n/request";
import { translate } from "@/i18n/translate";
import { AppError } from "./errors";
import { enabledLocales } from "./locales";

/** `enabled`: the languages offered (`enabledLocales()`), when one of them is behind a flag. */
export function errorResponse(e: unknown, req?: Request, enabled?: readonly Locale[]): Response {
  if (e instanceof AppError) {
    // Messages are written in English; the French dictionary translates them (see src/i18n/fr/server.ts).
    const message = req ? translate(localeOfRequest(req, enabled), e.template, e.vars) : e.message;
    return Response.json({ error: { code: e.code, message } }, { status: e.status });
  }
  if (e instanceof ZodError) {
    return Response.json({ error: { code: "INVALID_BODY", issues: req ? e.issues.map((i) => ({ ...i, message: translate(localeOfRequest(req, enabled), i.message) })) : e.issues } }, { status: 400 });
  }
  console.error(e);
  return Response.json({ error: { code: "INTERNAL" } }, { status: 500 });
}

/** CSRF protection on top of SameSite=Lax: a state-changing request must come from our own site. */
export function assertSameOrigin(req: Request) {
  if (req.method === "GET" || req.method === "HEAD" || req.method === "OPTIONS") return;
  const origin = req.headers.get("origin");
  if (!origin) return;
  const allowed = new Set([req.headers.get("host"), process.env.APP_URL ? new URL(process.env.APP_URL).host : null]);
  let host: string;
  try { host = new URL(origin).host; } catch { host = ""; }
  if (!allowed.has(host)) throw new AppError("FORBIDDEN_ORIGIN", "Origin not allowed");
}

/** Wraps a route handler: errors become clean JSON responses. */
export function handle<C>(fn: (req: Request, ctx: C) => Promise<Response>) {
  return async (req: Request, ctx: C) => {
    // Every API response depends on the request (session, database): never prerendered at build time, where a handler that
    // fails before touching cookies() (e.g. a feature flag turned off) would otherwise break the build.
    await connection();
    try {
      assertSameOrigin(req);
      return await fn(req, ctx);
    } catch (e) {
      // Next's own control flow (prerender bail-out on cookies()/headers, redirect, notFound) must reach Next, not become a 500.
      unstable_rethrow(e);
      return errorResponse(e, req, await enabledLocales().catch(() => undefined));
    }
  };
}
