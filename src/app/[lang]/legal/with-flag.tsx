import type { ReactNode } from "react";
import type { FlagKey } from "@/lib/flags";
import { isEnabled } from "@/server/flags";

/**
 * A passage of the legal texts that only applies once a feature is switched on (e.g. the people depicted and their model
 * releases, flag `modelReleases`): it is published at the moment the flag is turned on, never before, and withdrawn if the
 * flag is turned off again. Rendered on the server, inside the page's Suspense boundary (the flags are read from the database).
 */
export async function WithFlag({ flag, children }: { flag: FlagKey; children: ReactNode }) {
  return (await isEnabled(flag)) ? <>{children}</> : null;
}
