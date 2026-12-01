import { cookies } from "next/headers";
import { getCurrentUser, SESSION_COOKIE } from "@/server/auth";
import { mayUseUiSwitcher } from "@/server/super-admin";
import { UiSwitcher } from "./ui-switcher";

/**
 * Renders the design comparator for those allowed to use it (mayUseUiSwitcher: development, or a moderator in
 * production). Everyone else gets a reset of any version picked earlier, so a member who chose V2 while the switch was
 * public is not stuck on it without a way back.
 */
export async function UiSwitcherGate() {
  if (process.env.NODE_ENV !== "production") return <UiSwitcher allowed />;
  // Read outside the try: this is what makes the component dynamic (rendered per request, under its <Suspense>).
  const signedIn = (await cookies()).has(SESSION_COOKIE);
  let user = null;
  // A failed session lookup must not break the page around it: the switch is simply not shown.
  // Read-only: a server component cannot clear a stale session cookie (the next API call does).
  if (signedIn) try { user = await getCurrentUser({ readOnly: true }); } catch { user = null; }
  return <UiSwitcher allowed={mayUseUiSwitcher(user)} />;
}
