import "dotenv/config";
import { prisma } from "../src/server/db";
import { BOT_PREFIX, DEMO_PERKS, seedPerks } from "../src/server/demo-creators";

/**
 * Usage: npm run db:seed-perks. Gives the demo creators already in the database ("[Bot] …") their free and paid subscriptions
 * and streak goals (DEMO_PERKS), adding only what is missing. Safe on the closed beta: it never touches a real creator.
 */
async function main() {
  for (const handle of Object.keys(DEMO_PERKS)) {
    const creator = await prisma.creator.findUnique({ where: { handle }, select: { id: true, displayName: true } });
    if (!creator || !creator.displayName.startsWith(BOT_PREFIX)) { console.log(`${handle}: not a demo creator here, skipped`); continue; }
    console.log(`${handle}: ${await seedPerks(creator.id, handle)} added`);
  }
}

main()
  .finally(() => prisma.$disconnect())
  .catch((e) => {
    console.error(e);
    process.exit(1);
  });
