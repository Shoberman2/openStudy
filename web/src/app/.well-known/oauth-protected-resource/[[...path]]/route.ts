// What the MCP's addresses say about themselves (spec 54.5, RFC 9728).
export { preflight as OPTIONS } from "@/lib/server/http";
export { protectedResource as GET } from "@/lib/server/oauth-metadata";

export const dynamic = "force-dynamic";
