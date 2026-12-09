import { execFileSync } from "node:child_process";
import path from "node:path";
import { RUN_FILE } from "./run";

/**
 * Seeds the database the server under test reads (DATABASE_URL, STORAGE_DIR from the environment or .env) before the
 * journeys. Runs the seed in its own tsx process: it imports the app's server code (Prisma client, @/ paths).
 */
export default function globalSetup() {
  const root = path.resolve(__dirname, "..");
  execFileSync(path.join(root, "node_modules/.bin/tsx"), [path.join(__dirname, "seed.ts"), RUN_FILE], { cwd: root, stdio: "inherit" });
}
