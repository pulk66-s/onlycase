/** Runs once when the server starts. */
export async function register() {
  if (process.env.NEXT_RUNTIME !== "nodejs") return;
  const { demoteOtherAdmins } = await import("./server/super-admin");
  const demoted = await demoteOtherAdmins();
  if (demoted > 0) console.log(`SUPER_ADMIN_EMAIL is set: ${demoted} other moderator account(s) demoted.`);
}
