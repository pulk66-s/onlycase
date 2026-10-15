import { cookies } from "next/headers";
import { loginWithGoogle } from "@/server/accounts";
import { startSession } from "@/server/auth";
import { AppError } from "@/server/errors";
import { fetchGoogleProfile, googleConfigured } from "@/server/google";
import { appUrl } from "@/server/mail";
import { clientIp, rateLimit } from "@/server/ratelimit";
import { REFERRAL_COOKIE } from "@/server/referrals";

const back = (error?: string) =>
  new Response(null, { status: 303, headers: { Location: `${appUrl()}/${error ? `?error=${error}` : ""}` } });

export async function GET(req: Request) {
  if (!googleConfigured()) return back("google_unavailable");
  const jar = await cookies();
  const raw = jar.get("oc_oauth")?.value;
  jar.set("oc_oauth", "", { path: "/api/auth/google", maxAge: 0 });
  const params = new URL(req.url).searchParams;
  if (params.get("error")) return back("google_denied");

  let saved: { state: string; verifier: string; consent: boolean };
  try { saved = JSON.parse(raw ?? ""); } catch { return back("google_failed"); }
  const code = params.get("code");
  if (!code || !saved.state || params.get("state") !== saved.state) return back("google_failed");

  try {
    await rateLimit(`google-ip:${clientIp(req)}`, 30, 900_000);
    const profile = await fetchGoogleProfile(code, saved.verifier);
    const user = await loginWithGoogle(profile, saved.consent, jar.get(REFERRAL_COOKIE)?.value ?? null);
    await startSession(user.id);
    return back();
  } catch (e) {
    if (e instanceof AppError) return back(e.code === "CONSENT_REQUIRED" ? "google_consent" : (e.code === "ACCESS_NOT_GRANTED" || e.code === "INVITE_REQUIRED") ? "access_not_granted" : "google_failed");
    console.error(e);
    return back("google_failed");
  }
}
