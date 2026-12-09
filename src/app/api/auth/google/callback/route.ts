import { cookies } from "next/headers";
import { loginWithGoogle } from "@/server/accounts";
import { startSession, startTwoFactorChallenge } from "@/server/auth";
import { clientOf, failureReason, recordConnection } from "@/server/connection-log";
import { prisma } from "@/server/db";
import { AppError } from "@/server/errors";
import { fetchGoogleProfile, googleConfigured } from "@/server/google";
import { alertIfNewDevice } from "@/server/login-alerts";
import { appUrl } from "@/server/mail";
import { limitIp, rateLimit } from "@/server/ratelimit";
import { REFERRAL_COOKIE } from "@/server/referrals";
import { sameSecret } from "@/server/session";
import { needsSecondFactor } from "@/server/two-factor";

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
  if (!code || !saved.state || typeof saved.state !== "string" || !sameSecret(params.get("state") ?? "", saved.state)) return back("google_failed");

  const client = clientOf(req);
  let profile: Awaited<ReturnType<typeof fetchGoogleProfile>> | null = null;
  try {
    await rateLimit(`google-ip:${limitIp(req)}`, 30, 900_000);
    profile = await fetchGoogleProfile(code, saved.verifier);
    const user = await loginWithGoogle(profile, saved.consent, jar.get(REFERRAL_COOKIE)?.value ?? null);
    // Two-factor authentication (flag twoFactor): back to the sign-in screen, on its code step; no session yet.
    if (await needsSecondFactor(user.id)) {
      await startTwoFactorChallenge(user.id, "google");
      return new Response(null, { status: 303, headers: { Location: `${appUrl()}/?twofactor=1` } });
    }
    await startSession(user.id, req);
    // New sign-in alert (flag loginAlerts): checked and emailed after the answer.
    alertIfNewDevice(await recordConnection(client, { method: "google", success: true, userId: user.id }));
    return back();
  } catch (e) {
    // Connection log: every refused Google sign-in past the rate limit, with the account it matched if any.
    if (!(e instanceof AppError && e.code === "RATE_LIMITED")) {
      const p = profile;
      // The account linked to this Google identity, else the one with its address (same order as the Rust server).
      const byGoogle = p ? await prisma.user.findUnique({ where: { googleId: String(p.sub) }, select: { id: true } }).catch(() => null) : null;
      const user = byGoogle ?? (p ? await prisma.user.findUnique({ where: { email: String(p.email).trim().toLowerCase() }, select: { id: true } }).catch(() => null) : null);
      await recordConnection(client, { method: "google", success: false, userId: user?.id, reason: failureReason(e) });
    }
    if (e instanceof AppError) return back(e.code === "CONSENT_REQUIRED" ? "google_consent" : (e.code === "ACCESS_NOT_GRANTED" || e.code === "INVITE_REQUIRED") ? "access_not_granted" : "google_failed");
    console.error(e);
    return back("google_failed");
  }
}
