// The token endpoint (spec 54.5): an assistant swaps its code, or a refresh token, for new tokens.
import { billingEnabled } from "@/lib/server/billing";
import { preflight, withCors } from "@/lib/server/http";
import { answerToken } from "@/lib/server/oauth";
import { oauthForm } from "@/lib/server/oauth-form";

export const dynamic = "force-dynamic";

export const OPTIONS = preflight;
export async function POST(req: Request): Promise<Response> {
  if (!billingEnabled()) return withCors(Response.json({ error: "temporarily_unavailable" }, { status: 503 }));
  return withCors(await oauthForm(req, (form) => answerToken(form, req.headers.get("authorization"))));
}
