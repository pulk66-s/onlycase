import { prisma } from "./db";

/**
 * SUPER_ADMIN_EMAIL: the one address allowed to moderate. When it's set, that account is the only ADMIN: it is promoted as soon
 * as it signs in, any other ADMIN is demoted at startup, and `requireAdmin` refuses everyone else. Moderation notifications
 * (new beta access requests…) are sent to it. Unset (development), roles are whatever the database says.
 */
export const superAdminEmail = () => process.env.SUPER_ADMIN_EMAIL?.trim().toLowerCase() || null;

export const isSuperAdmin = (email: string) => {
  const admin = superAdminEmail();
  return admin !== null && email.trim().toLowerCase() === admin;
};

/**
 * May this account use the moderation tools? `twoFactorLocked` (set by `getCurrentUser`, flag twoFactor): the session did not
 * pass two-factor authentication, so the moderator is a member for now.
 */
export const mayModerate = (user: { email: string; role: string; twoFactorLocked?: boolean }) =>
  !user.twoFactorLocked && user.role === "ADMIN" && (superAdminEmail() === null || isSuperAdmin(user.email));

/** The design comparator (ui-switcher.tsx) is a team tool: always in development, and in production for moderators only. */
export const mayUseUiSwitcher = (user: { email: string; role: string } | null, nodeEnv = process.env.NODE_ENV) =>
  nodeEnv !== "production" || (!!user && mayModerate(user));

/** Gives the super admin the ADMIN role if they don't have it yet. */
export async function promoteIfSuperAdmin<U extends { id: string; email: string; role: string }>(user: U): Promise<U> {
  if (user.role === "ADMIN" || !isSuperAdmin(user.email)) return user;
  await prisma.user.update({ where: { id: user.id }, data: { role: "ADMIN" } });
  return { ...user, role: "ADMIN" };
}

/** Startup: demotes every ADMIN other than the super admin (back to CREATOR when they run an active creator profile). */
export async function demoteOtherAdmins() {
  const admin = superAdminEmail();
  if (!admin) return 0;
  const others = await prisma.user.findMany({ where: { role: "ADMIN", email: { not: admin } }, select: { id: true, creator: { select: { active: true } } } });
  for (const u of others) await prisma.user.update({ where: { id: u.id }, data: { role: u.creator?.active ? "CREATOR" : "USER" } });
  return others.length;
}
