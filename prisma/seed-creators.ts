import "dotenv/config";
import { prisma } from "../src/server/db";
import { seedDemoCreators } from "../src/server/demo-creators";

/**
 * Usage: npm run db:seed-creators. Creates the missing demo creators and redraws the pictures of the existing ones
 * (Wikimedia Commons, needs internet the first time; the downloads are cached afterwards).
 */
seedDemoCreators("onlycase-dev", { refreshArt: true, log: (m) => console.log(m) })
  .then((handles) => console.log(`Demo creators ready: ${handles.join(", ")} (password onlycase-dev).`))
  .finally(() => prisma.$disconnect())
  .catch((e) => {
    console.error(e);
    process.exit(1);
  });
