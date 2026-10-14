import { prisma } from "../src/server/db";
import { createDemoSeries } from "../src/server/demo";
import { seedDemoCreators } from "../src/server/demo-creators";
import { seedDemoMedia } from "../src/server/demo-media";
import { hashPassword } from "../src/server/password";
import { createUser } from "../src/server/users";

/** Local development account: email + password sign-in without going through the mailbox. */
const DEV_EMAIL = "dev@onlycase.local";
const DEV_PASSWORD = "onlycase-dev";

async function ensureDevUser() {
  const now = new Date();
  const data = {
    passwordHash: await hashPassword(DEV_PASSWORD),
    emailVerifiedAt: now, ageVerifiedAt: now, termsAcceptedAt: now, adultDeclaredAt: now,
    role: "ADMIN" as const, // the dev account can open the moderation panel
  };
  const existing = await prisma.user.findUnique({ where: { email: DEV_EMAIL } });
  if (existing) {
    if (!existing.passwordHash || existing.role !== "ADMIN") await prisma.user.update({ where: { id: existing.id }, data });
    return;
  }
  const user = await createUser({ email: DEV_EMAIL, username: "dev", ageVerifiedAt: now });
  await prisma.user.update({ where: { id: user.id }, data });
}

async function main() {
  if (process.env.NODE_ENV === "production") throw new Error("The demo seed is reserved for development.");
  if (await prisma.series.findUnique({ where: { slug: "golden-hour" } })) {
    console.log("Demo data already present.");
  } else {
    await createDemoSeries();
    console.log("Series golden-hour created.");
  }
  try {
    const n = await seedDemoMedia();
    console.log(n ? `${n} demo photo(s) now use real media.` : "Demo media already in place.");
  } catch (e) {
    console.warn(`Demo media skipped (${(e as Error).message}); retry with npm run db:seed-media.`);
  }
  await ensureDevUser();
  const creators = await seedDemoCreators(DEV_PASSWORD);
  console.log(creators.length ? `Demo creators created: ${creators.join(", ")} (password ${DEV_PASSWORD}).` : "Demo creators already present.");
  console.log(`Dev account: ${DEV_EMAIL} / ${DEV_PASSWORD}.`);
}

main()
  .finally(() => prisma.$disconnect())
  .catch((e) => {
    console.error(e);
    process.exit(1);
  });
