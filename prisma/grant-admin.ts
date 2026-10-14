import "dotenv/config";
import { prisma } from "../src/server/db";

/** Usage: npm run admin:grant -- <email> [revoke]. Moderators are only ever made from the command line (or SUPER_ADMIN_EMAIL). */
async function main() {
  const [email, mode] = process.argv.slice(2);
  if (!email) throw new Error("Usage: npm run admin:grant -- <email> [revoke]");
  const user = await prisma.user.findUnique({ where: { email: email.trim().toLowerCase() } });
  if (!user) throw new Error(`No account with the email ${email}.`);
  const revoke = mode === "revoke";
  const superAdmin = process.env.SUPER_ADMIN_EMAIL?.trim().toLowerCase();
  if (!revoke && superAdmin && user.email !== superAdmin) throw new Error(`SUPER_ADMIN_EMAIL is set: only ${superAdmin} can be a moderator.`);
  // Back to CREATOR when the account has an active creator profile, otherwise USER.
  const creator = revoke ? await prisma.creator.findUnique({ where: { userId: user.id } }) : null;
  const role = revoke ? (creator?.active ? "CREATOR" : "USER") : "ADMIN";
  await prisma.user.update({ where: { id: user.id }, data: { role } });
  console.log(`@${user.username} (${user.email}) is now ${role}.`);
}

main()
  .finally(() => prisma.$disconnect())
  .catch((e) => { console.error(e instanceof Error ? e.message : e); process.exit(1); });
