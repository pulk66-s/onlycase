// Runs in the browser before hydration, on every page (Next's instrumentation-client convention).
import { installClientErrorReporting } from "@/lib/client-error-report";

// Browser error reports (flag `clientErrors`, src/lib/client-error-report.ts): listeners only; nothing is read or sent
// until an error happens, and nothing at all while the flag is off.
try {
  installClientErrorReporting();
} catch {
  // Never let the reporting break the page.
}
