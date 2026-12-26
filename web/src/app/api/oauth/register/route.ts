// Registration (spec 54.5, RFC 7591) for assistants that do not publish their details at an address of
// their own. It gives out an id and nothing else: what the assistant may do is asked on the consent page.
import { billingEnabled } from "@/lib/server/billing";
import { NO_STORE, preflight, readText, withCors } from "@/lib/server/http";
import { registerClient } from "@/lib/server/oauth-clients";

export const dynamic = "force-dynamic";

const refuse = (error: string, error_description: string, status: number, headers = {}) => withCors(Response.json({ error, error_description }, { status, headers: { ...NO_STORE, ...headers } }));

export const OPTIONS = preflight;
export async function POST(req: Request): Promise<Response> {
  if (!billingEnabled()) return refuse("temporarily_unavailable", "Accounts are off", 503);
  let body: unknown = null;
  try {
    body = JSON.parse((await readText(req, 16 * 1024)) ?? "");
  } catch {
    /* not JSON, or too large: refused below as no object */
  }
  try {
    const r = await registerClient(body, (req.headers.get("x-forwarded-for") ?? "").split(",")[0].trim());
    if ("error" in r) return r.error === "too_many" ? refuse("temporarily_unavailable", r.description, 429, { "retry-after": "600" }) : refuse(r.error, r.description, 400);
    const { id, name, redirects } = r.client;
    return withCors(
      Response.json(
        {
          client_id: id,
          client_id_issued_at: Math.floor(Date.now() / 1000),
          client_name: name,
          redirect_uris: redirects,
          grant_types: ["authorization_code", "refresh_token"],
          response_types: ["code"],
          token_endpoint_auth_method: "none",
        },
        { status: 201, headers: NO_STORE },
      ),
    );
  } catch {
    return refuse("temporarily_unavailable", "Try again in a minute", 503);
  }
}
