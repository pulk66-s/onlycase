import "dotenv/config";
import { prisma } from "../src/server/db";
import { seedDemoCreators } from "../src/server/demo-creators";

/**
 * Usage: npm run db:seed-catalog. Adds the demo creators, collections, perks, and photos and cases of existing collections
 * (DEMO_ADDITIONS, see syncSeries) that are missing, without redrawing
 * the pictures of what already exists (Wikimedia Commons, needs internet the first time). Only touches "[Bot] …" creators.
 */
seedDemoCreators("onlycase-dev", { log: (m) => console.log(m) })
  .then((handles) => console.log(`Demo catalog ready: ${handles.join(", ") || "nothing to add"}.`))
  .finally(() => prisma.$disconnect())
  .catch((e) => {
    console.error(e);
    process.exit(1);
  });
