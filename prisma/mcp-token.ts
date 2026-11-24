import "dotenv/config";
import { parseArgs } from "node:util";
import { createApiToken, listApiTokens, revokeApiToken, type ApiScope } from "../src/server/api-tokens";
import { prisma } from "../src/server/db";

const USAGE = `Usage:
  npm run mcp:token -- <email> [--name "Claude Code"] [--admin] [--write] [--days 90]   creates a token (shown once;
                                                                                      --write: admin:write too, for my_world)
  npm run mcp:token -- <email> --list                                         lists the account's tokens
  npm run mcp:token -- <email> --revoke <id>                                  revokes one`;

/** MCP access tokens are handed out from the command line only (no UI yet): whoever runs this already has the server. */
async function main() {
  const { values, positionals } = parseArgs({
    allowPositionals: true,
    options: { name: { type: "string" }, admin: { type: "boolean" }, write: { type: "boolean" }, days: { type: "string" }, list: { type: "boolean" }, revoke: { type: "string" } },
  });
  const email = positionals[0];
  if (!email) throw new Error(USAGE);
  const user = await prisma.user.findUnique({ where: { email: email.trim().toLowerCase() } });
  if (!user) throw new Error(`No account with the email ${email}.`);

  if (values.list) {
    const tokens = await listApiTokens(user.id);
    if (tokens.length === 0) console.log(`@${user.username} has no token.`);
    for (const t of tokens) console.log(`${t.id}  ${t.name}  [${t.scopes.join(", ")}]  expires ${t.expiresAt.toISOString().slice(0, 10)}  last used ${t.lastUsedAt?.toISOString() ?? "never"}`);
    return;
  }
  if (values.revoke) {
    await revokeApiToken(user.id, values.revoke);
    console.log(`Token ${values.revoke} revoked.`);
    return;
  }

  const scopes: ApiScope[] = values.admin ? ["read", "admin:read", ...(values.write ? ["admin:write" as const] : [])] : ["read"];
  const t = await createApiToken(user.id, { name: values.name ?? "Claude Code", scopes, days: values.days ? Number(values.days) : undefined });
  const url = new URL("/api/mcp", process.env.APP_URL ?? "http://localhost:3000").toString();
  console.log(`Token for @${user.username} [${t.scopes.join(", ")}], valid until ${t.expiresAt.toISOString().slice(0, 10)}. It won't be shown again.\n`);
  console.log(t.token);
  console.log(`\nClaude Code:\n  claude mcp add --transport http onlycase ${url} --header "Authorization: Bearer ${t.token}"`);
}

main()
  .finally(() => prisma.$disconnect())
  .catch((e) => { console.error(e instanceof Error ? e.message : e); process.exit(1); });
