import { z } from "zod";
import { register } from "@/server/accounts";
import { handle } from "@/server/http";
import { clientIp, rateLimit } from "@/server/ratelimit";

const body = z.object({
  email: z.string().email().max(254),
  username: z.string().regex(/^[a-zA-Z0-9_]{3,20}$/, "3 à 20 caractères : lettres, chiffres ou _"),
  password: z.string().min(1).max(200),
  acceptTerms: z.boolean(),
  adult: z.boolean(),
});

/** Crée le compte et envoie le lien de vérification. La réponse ne dit pas si l'e-mail existait déjà. */
export const POST = handle(async (req) => {
  rateLimit(`register:${clientIp(req)}`, 10, 3_600_000);
  await register(body.parse(await req.json()));
  return Response.json({ ok: true });
});
