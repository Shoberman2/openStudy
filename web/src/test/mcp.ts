// Talks to one of the MCP's routes the way an assistant does (JSON-RPC over HTTP), for tests.
type Handler = (req: Request) => Promise<Response>;
export type Tool = { name: string; title: string; description: string; inputSchema: { properties: Record<string, unknown>; required?: string[] }; annotations: Record<string, boolean>; _meta: Record<string, unknown> };
export type Said = {
  text: string;
  /** The text as JSON, for the tools that answer with it. */
  data: any; // eslint-disable-line @typescript-eslint/no-explicit-any
  failed: boolean;
  meta?: Record<string, unknown>;
};

export const message = (address: string, token: string | null, method: string, params: Record<string, unknown> = {}) =>
  new Request(address, {
    method: "POST",
    headers: { ...(token ? { authorization: `Bearer ${token}` } : {}), "content-type": "application/json", accept: "application/json, text/event-stream", "mcp-protocol-version": "2025-06-18" },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
  });

/** An answer's result, which can come as JSON or as one event of a stream. */
export async function resultOf(res: Response) {
  const raw = await res.text();
  const json = JSON.parse(raw.trim().startsWith("{") ? raw : raw.split("\n").find((l) => l.startsWith("data:"))!.slice(5));
  if (json.error) throw new Error(json.error.message);
  return json.result;
}

/** An assistant with this key or token at this address. */
export function assistant(handler: Handler, address: string, token: string) {
  const send = async (method: string, params?: Record<string, unknown>) => resultOf(await handler(message(address, token, method, params)));
  return {
    instructions: async (): Promise<string> => (await send("initialize", { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "test", version: "1" } })).instructions,
    tools: async (): Promise<Tool[]> => (await send("tools/list")).tools,
    call: async (name: string, args: Record<string, unknown> = {}): Promise<Said> => {
      const r = await send("tools/call", { name, arguments: args });
      const { text } = r.content[0];
      return { text, data: /^[[{]/.test(text) ? JSON.parse(text) : null, failed: r.isError === true, meta: r._meta };
    },
  };
}
