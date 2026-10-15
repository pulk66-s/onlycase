import "dotenv/config";
import { prisma } from "../src/server/db";
import { runDemoFans } from "../src/server/demo-fans";

/**
 * Usage: npm run db:seed-fans. Creates the demo members ("bot_…", no password) and brings their streaks with the demo creators
 * up to today. Safe on the closed beta: only "[Bot]" creators are followed, and the server keeps the streaks going afterwards.
 */
runDemoFans({ create: true })
  .then((r) => console.log(`Demo fans: ${r.fans} on a streak (${r.checkIns} check-in(s) replayed).`))
  .finally(() => prisma.$disconnect())
  .catch((e) => {
    console.error(e);
    process.exit(1);
  });
