// The assistants' MCP (spec 43, 51, 54) at its first address, which every assistant key was given with.
// The same as /mcp; see lib/server/assistant-mcp.ts.
import { assistantRoute } from "@/lib/server/assistant-mcp";

export const dynamic = "force-dynamic";

export const { GET, POST, DELETE, OPTIONS } = assistantRoute("/api/remember");
