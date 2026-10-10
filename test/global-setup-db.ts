import { execSync } from "node:child_process";
import { config } from "dotenv";

/** Applique les migrations sur la base de test avant la suite. */
export default function setup() {
  const env = { ...process.env };
  config({ path: ".env.test", override: true, quiet: true, processEnv: env });
  execSync("npx prisma migrate deploy", { env, stdio: "pipe" });
}
