import { WebStandardStreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/webStandardStreamableHttp.js";
import { authenticateBearer } from "@/server/api-tokens";
import { clientOf } from "@/server/connection-log";
import { requireFlag } from "@/server/flags";
import { handle } from "@/server/http";
import { buildMcpServer } from "@/server/mcp/server";
import { rateLimit } from "@/server/ratelimit";
import { JSON_BODY_MAX_BYTES } from "@/server/request-body";

/** Calls per token and per minute: well above what an assistant does in a conversation, low enough to stop a runaway loop. */
const CALLS_PER_MINUTE = 120;

/**
 * MCP endpoint (Streamable HTTP, stateless: one request = one JSON-RPC exchange, no session to keep between instances).
 * Bearer token only (npm run mcp:token): the session cookie is never accepted here. GET (server-sent stream) and DELETE (end
 * of session) have nothing to serve in stateless mode, so Next answers them 405. The transport reads the body itself, capped
 * like every other JSON route (over the cap: its own JSON-RPC 413).
 */
export const POST = handle(async (req) => {
  await requireFlag("mcp");
  const caller = await authenticateBearer(req.headers.get("authorization"), clientOf(req));
  await rateLimit(`mcp:${caller.tokenId}`, CALLS_PER_MINUTE, 60_000);
  const server = buildMcpServer(caller);
  const transport = new WebStandardStreamableHTTPServerTransport({ sessionIdGenerator: undefined, enableJsonResponse: true, maxRequestBodySize: JSON_BODY_MAX_BYTES });
  await server.connect(transport);
  return transport.handleRequest(req);
});
