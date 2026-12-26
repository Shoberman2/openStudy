import "server-only";
// Small helpers for routes that other people's programs call (spec 54.5).

/** The request's body as text, or null when it is larger than `max` bytes; no more than that is read. */
export async function readText(req: Request, max: number): Promise<string | null> {
  if (Number(req.headers.get("content-length") ?? 0) > max) return null;
  if (!req.body) return "";
  const reader = req.body.getReader();
  const parts: Uint8Array[] = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) return Buffer.concat(parts).toString("utf8");
    size += value.byteLength;
    if (size > max) {
      await reader.cancel();
      return null;
    }
    parts.push(value);
  }
}

/**
 * Lets a page on another site read the answer, for assistants that run in a browser. Safe with any site:
 * these routes look only at what the request itself carries, never at a cookie the browser adds.
 */
export function withCors(res: Response): Response {
  const headers = new Headers(res.headers);
  headers.set("access-control-allow-origin", "*");
  headers.set("access-control-expose-headers", "www-authenticate, mcp-session-id, mcp-protocol-version");
  return new Response(res.body, { status: res.status, statusText: res.statusText, headers });
}

/** The answer to a browser that asks first whether it may send a request from another site. */
export const preflight = (req: Request): Response =>
  new Response(null, {
    status: 204,
    headers: {
      "access-control-allow-origin": "*",
      "access-control-allow-methods": "GET, POST, DELETE, OPTIONS",
      "access-control-allow-headers": req.headers.get("access-control-request-headers") ?? "authorization, content-type",
      "access-control-max-age": "86400",
      vary: "access-control-request-headers",
    },
  });

/** An answer that holds something private or used once: never kept by a browser or a proxy. */
export const NO_STORE = { "cache-control": "no-store" };
