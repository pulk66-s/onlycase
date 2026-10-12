import { verifyEmail } from "@/server/accounts";
import { AppError } from "@/server/errors";
import { appUrl } from "@/server/mail";

/** Link received by email: validates the address then redirects to the sign-in screen. */
export async function GET(req: Request) {
  const token = new URL(req.url).searchParams.get("token") ?? "";
  let result = "verified";
  try {
    await verifyEmail(token);
  } catch (e) {
    if (!(e instanceof AppError)) throw e;
    result = "invalid_link";
  }
  return new Response(null, { status: 303, headers: { Location: `${appUrl()}/?${result === "verified" ? "verified=1" : "error=invalid_link"}` } });
}
