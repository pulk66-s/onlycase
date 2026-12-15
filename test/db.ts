import { settleBackground } from "@/server/background";
import { prisma } from "@/server/db";
import { resetFlagCache } from "@/server/flags";

/**
 * Empties all tables (TRUNCATE does not fire Opening's append-only trigger). Waits first for the work a previous test left
 * running in the background (emails, logs): its writes would otherwise deadlock with the TRUNCATE (seen in CI on 15/12).
 */
export async function resetDb() {
  await settleBackground();
  const tables = await prisma.$queryRaw<{ tablename: string }[]>`
    SELECT tablename FROM pg_tables WHERE schemaname = 'public' AND tablename <> '_prisma_migrations'`;
  await prisma.$executeRawUnsafe(`TRUNCATE ${tables.map((t) => `"${t.tablename}"`).join(", ")} CASCADE`);
  resetFlagCache();
}
