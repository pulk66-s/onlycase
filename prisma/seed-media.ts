import "dotenv/config";
import { prisma } from "../src/server/db";
import { seedDemoMedia } from "../src/server/demo-media";

/** Usage: npm run db:seed-media. Gives the demo series real images, GIFs and videos (needs internet the first time). */
seedDemoMedia()
  .then((n) => console.log(`${n} demo photo(s) now use real media.`))
  .finally(() => prisma.$disconnect())
  .catch((e) => {
    console.error(e);
    process.exit(1);
  });
