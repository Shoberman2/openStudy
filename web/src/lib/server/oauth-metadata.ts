import "server-only";
// The two documents an assistant reads to find out how to connect by signing in (spec 54.5). Public,
// with nothing private in them. The route files under app/.well-known only point here.
import { getPublicOrigin } from "mcp-handler";
import { withCors } from "./http";
import { MCP_PATHS, metadataPath, resourceMetadata, serverMetadata } from "./oauth";

const KEEP = { "cache-control": "max-age=300" };

/** What the MCP address after the well-known part says about itself; without one, the address to paste (`/mcp`). */
export function protectedResource(req: Request): Response {
  const path = new URL(req.url).pathname.slice(metadataPath("").length).replace(/\/$/, "");
  const mcp = path === "" ? MCP_PATHS[0] : MCP_PATHS.find((p) => p === path);
  return withCors(mcp ? Response.json(resourceMetadata(getPublicOrigin(req), mcp), { headers: KEEP }) : Response.json({ error: "not_found" }, { status: 404 }));
}

/** How to ask for access here, and what is supported. */
export const authorizationServer = (req: Request): Response => withCors(Response.json(serverMetadata(getPublicOrigin(req)), { headers: KEEP }));
