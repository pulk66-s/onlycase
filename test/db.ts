import { prisma } from "@/server/db";
import { resetFlagCache } from "@/server/flags";

/** Empties all tables (TRUNCATE does not fire Opening's append-only trigger). */
export async function resetDb() {
  const tables = await prisma.$queryRaw<{ tablename: string }[]>`
    SELECT tablename FROM pg_tables WHERE schemaname = 'public' AND tablename <> '_prisma_migrations'`;
  await prisma.$executeRawUnsafe(`TRUNCATE ${tables.map((t) => `"${t.tablename}"`).join(", ")} CASCADE`);
  resetFlagCache();
}
