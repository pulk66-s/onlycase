import { readFileSync } from "node:fs";
import path from "node:path";
import type { RunData } from "./seed";

/** Written by the global setup (e2e/seed.ts): the accounts and links of this run. */
export const RUN_FILE = path.join(__dirname, ".run.json");

let cached: RunData | null = null;
export const runData = (): RunData => (cached ??= JSON.parse(readFileSync(RUN_FILE, "utf8")) as RunData);

/** The flags e2e/flags.spec.ts switches on, one journey at a time (e2e/flags.ts); the seed puts them back to their defaults. */
export const E2E_FLAGS = ["onboardingTips", "ageGate", "privateMedia", "combat", "clientErrors", "twoFactor", "dsa"] as const;
export type E2EFlag = (typeof E2E_FLAGS)[number];
