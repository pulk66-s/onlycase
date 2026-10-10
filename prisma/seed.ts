import { prisma } from "../src/server/db";
import { createDemoSeries } from "../src/server/demo";
import { hashPassword } from "../src/server/password";
import { createUser } from "../src/server/users";

/** Compte de développement local : connexion e-mail + mot de passe sans passer par la boîte mail. */
const DEV_EMAIL = "dev@onlycase.local";
const DEV_PASSWORD = "onlycase-dev";

async function ensureDevUser() {
  const now = new Date();
  const data = {
    passwordHash: await hashPassword(DEV_PASSWORD),
    emailVerifiedAt: now, ageVerifiedAt: now, termsAcceptedAt: now, adultDeclaredAt: now,
  };
  const existing = await prisma.user.findUnique({ where: { email: DEV_EMAIL } });
  if (existing) {
    if (!existing.passwordHash) await prisma.user.update({ where: { id: existing.id }, data });
    return;
  }
  const user = await createUser({ email: DEV_EMAIL, username: "dev", ageVerifiedAt: now });
  await prisma.user.update({ where: { id: user.id }, data });
}

async function main() {
  if (process.env.NODE_ENV === "production") throw new Error("Le seed de démo est réservé au développement.");
  if (await prisma.series.findUnique({ where: { slug: "golden-hour" } })) {
    console.log("Données de démo déjà présentes.");
  } else {
    await createDemoSeries();
    console.log("Série golden-hour créée.");
  }
  await ensureDevUser();
  console.log(`Compte de dev : ${DEV_EMAIL} / ${DEV_PASSWORD}.`);
}

main()
  .finally(() => prisma.$disconnect())
  .catch((e) => {
    console.error(e);
    process.exit(1);
  });
