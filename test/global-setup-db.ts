import { execSync } from "node:child_process";
import { config } from "dotenv";

/** Applies migrations to the test database before the suite. */
export default function setup() {
  const env = { ...process.env };
  config({ path: ".env.test", override: true, quiet: true, processEnv: env });
  execSync("npx prisma migrate deploy", { env, stdio: "pipe" });
}
