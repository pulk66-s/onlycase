import { prisma } from "../src/server/db";
import { createDemoSeries } from "../src/server/demo";
import { seedDemoCreators } from "../src/server/demo-creators";
import { runDemoFans } from "../src/server/demo-fans";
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

/** Two subscription offers on the demo drop, so the subscription flow can be tried right away. */
async function ensureDemoPlans() {
  const kase = await prisma.case.findUnique({ where: { slug: "golden-hour" }, include: { series: true } });
  if (!kase || (await prisma.subscriptionPlan.count({ where: { caseId: kase.id } })) > 0) return;
  await prisma.subscriptionPlan.createMany({
    data: [
      { creatorId: kase.series.creatorId, caseId: kase.id, name: "Weekly fan", description: "Two cases every week.", priceCents: 499, intervalDays: 7, casesPerInterval: 2 },
      { creatorId: kase.series.creatorId, caseId: kase.id, name: "Monthly collector", priceCents: 1499, intervalDays: 30, casesPerInterval: 8 },
    ],
  });
  console.log("Demo subscription offers created.");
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
  await ensureDemoPlans();
  await ensureDevUser();
  const creators = await seedDemoCreators(DEV_PASSWORD, { log: (m) => console.log(m) });
  console.log(creators.length ? `Demo creators created: ${creators.join(", ")} (password ${DEV_PASSWORD}).` : "Demo creators already present.");
  const fans = await runDemoFans({ create: true });
  console.log(`Demo fans: ${fans.fans} on a streak (${fans.checkIns} check-in(s) replayed).`);
  console.log(`Dev account: ${DEV_EMAIL} / ${DEV_PASSWORD}.`);
}

main()
  .finally(() => prisma.$disconnect())
  .catch((e) => {
    console.error(e);
    process.exit(1);
  });
