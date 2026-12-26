// The assistants' MCP (spec 43, 51, 54) at the address to paste; see lib/server/assistant-mcp.ts.
import { assistantRoute } from "@/lib/server/assistant-mcp";

export const dynamic = "force-dynamic";

export const { GET, POST, DELETE, OPTIONS } = assistantRoute("/mcp");
