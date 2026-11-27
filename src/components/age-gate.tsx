import { cookies } from "next/headers";
import type { ReactNode } from "react";
import { AGE_COOKIE, needsAgeGate } from "@/lib/age-gate";
import { FLAGS } from "@/lib/flags";
import { SESSION_COOKIE } from "@/server/auth";
import { isEnabled } from "@/server/flags";
import { AgeGateDialog } from "./age-gate-dialog";

/**
 * Wraps a public page that shows creator content. With the `ageGate` flag off, or for a signed-in member, or once the visitor
 * confirmed their age, the page is returned untouched. Otherwise it is still rendered in full on the server (search engines
 * index it as before) and the "18 or older" gate is laid over it, the page underneath inert until the visitor answers.
 */
export async function AgeGate({ children }: { children: ReactNode }) {
  const jar = await cookies();
  // The public pages must render even if the database is unreachable: the flag then keeps its default.
  const enabled = await isEnabled("ageGate").catch(() => FLAGS.ageGate.default);
  if (!needsAgeGate({ enabled, signedIn: jar.has(SESSION_COOKIE), cookieValue: jar.get(AGE_COOKIE)?.value })) return children;
  return <AgeGateDialog>{children}</AgeGateDialog>;
}
