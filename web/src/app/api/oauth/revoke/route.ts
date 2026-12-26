// The revocation endpoint (spec 54.5, RFC 7009): an assistant that is being disconnected gives its token back.
import { billingEnabled } from "@/lib/server/billing";
import { preflight, withCors } from "@/lib/server/http";
import { answerRevoke } from "@/lib/server/oauth";
import { oauthForm } from "@/lib/server/oauth-form";

export const dynamic = "force-dynamic";

export const OPTIONS = preflight;
export async function POST(req: Request): Promise<Response> {
  if (!billingEnabled()) return withCors(Response.json({ error: "temporarily_unavailable" }, { status: 503 }));
  return withCors(await oauthForm(req, (form) => answerRevoke(form)));
}
