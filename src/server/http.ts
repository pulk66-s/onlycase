import { ZodError } from "zod";
import { AppError } from "./errors";

export function errorResponse(e: unknown): Response {
  if (e instanceof AppError) {
    return Response.json({ error: { code: e.code, message: e.message } }, { status: e.status });
  }
  if (e instanceof ZodError) {
    return Response.json({ error: { code: "INVALID_BODY", issues: e.issues } }, { status: 400 });
  }
  console.error(e);
  return Response.json({ error: { code: "INTERNAL" } }, { status: 500 });
}

/** Protection CSRF en plus de SameSite=Lax : une requête qui modifie l'état doit venir de notre propre site. */
function assertSameOrigin(req: Request) {
  if (req.method === "GET" || req.method === "HEAD" || req.method === "OPTIONS") return;
  const origin = req.headers.get("origin");
  if (!origin) return;
  const allowed = new Set([req.headers.get("host"), process.env.APP_URL ? new URL(process.env.APP_URL).host : null]);
  let host: string;
  try { host = new URL(origin).host; } catch { host = ""; }
  if (!allowed.has(host)) throw new AppError("FORBIDDEN_ORIGIN", "Origine non autorisée");
}

/** Enveloppe un handler de route : les erreurs deviennent des réponses JSON propres. */
export function handle<C>(fn: (req: Request, ctx: C) => Promise<Response>) {
  return async (req: Request, ctx: C) => {
    try {
      assertSameOrigin(req);
      return await fn(req, ctx);
    } catch (e) {
      return errorResponse(e);
    }
  };
}
