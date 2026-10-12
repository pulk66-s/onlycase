import { cookies } from "next/headers";
import { appUrl } from "@/server/mail";
import { googleConfigured, startGoogleFlow } from "@/server/google";

/** Starts the Google sign-in. `?consent=1` = the user ticked "18 years old + terms" (required to create an account). */
export async function GET(req: Request) {
  if (!googleConfigured()) return new Response(null, { status: 303, headers: { Location: `${appUrl()}/?error=google_unavailable` } });
  const consent = new URL(req.url).searchParams.get("consent") === "1";
  const { state, verifier, url } = startGoogleFlow();
  (await cookies()).set("oc_oauth", JSON.stringify({ state, verifier, consent }), {
    httpOnly: true, sameSite: "lax", secure: process.env.NODE_ENV === "production", path: "/api/auth/google", maxAge: 600,
  });
  return new Response(null, { status: 303, headers: { Location: url } });
}
