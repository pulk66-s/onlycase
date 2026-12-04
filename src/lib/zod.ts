import { z } from "zod";

/**
 * zod for the modules that also run in the browser. There, zod's fast path probes `Function("")` once, which the site's
 * CSP refuses (no 'unsafe-eval'): zod catches it and falls back to its plain path, but the browser still logs a
 * violation (and reports it under the report-only policy of src/lib/csp.ts). `jitless` skips the probe and takes that
 * same plain path directly. The server keeps the fast path.
 */
if (typeof window !== "undefined") z.config({ jitless: true });

export { z };
