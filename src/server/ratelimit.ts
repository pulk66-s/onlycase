import { AppError } from "./errors";

/**
 * Limiteur en mémoire (fenêtre glissante) contre le brute-force. Suffisant pour un seul serveur ;
 * à remplacer par un stockage partagé (Redis…) dès qu'il y a plusieurs instances.
 */
const hits = new Map<string, number[]>();

export function rateLimit(key: string, max: number, windowMs: number) {
  const now = Date.now();
  const recent = (hits.get(key) ?? []).filter((t) => now - t < windowMs);
  if (recent.length >= max) throw new AppError("RATE_LIMITED", "Trop de tentatives. Réessaie dans quelques minutes.");
  recent.push(now);
  hits.set(key, recent);
  if (hits.size > 10_000) for (const [k, v] of hits) if (v.every((t) => now - t >= windowMs)) hits.delete(k);
}

export const clientIp = (req: Request) =>
  req.headers.get("x-forwarded-for")?.split(",")[0].trim() || req.headers.get("x-real-ip") || "local";
