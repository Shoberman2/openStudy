// The consent page's two calls (spec 54.5). GET says what an assistant asks for; POST takes the owner's
// answer ({request: the page's query, allow: the permissions left on, none for "Not now"}) and returns
// where to take the browser. Both need the signed-in account, and both check the whole request.
import { getPublicOrigin } from "mcp-handler";
import { NO_STORE } from "@/lib/server/http";
import { answerRequest, checkRequest, type Checked } from "@/lib/server/oauth";
import { isLoopback } from "@/lib/server/oauth-clients";
import { withUser } from "@/lib/server/with-user";

export const dynamic = "force-dynamic";

/** An answer that is not a question for the owner: why the page cannot ask, or where the browser goes instead. */
const instead = (checked: Exclude<Checked, { asked: unknown }>) =>
  "to" in checked ? Response.json({ to: checked.to }, { headers: NO_STORE }) : Response.json({ refused: checked.refused }, { status: 400, headers: NO_STORE });

export const GET = (req: Request) =>
  withUser(req, async () => {
    const checked = await checkRequest(new URL(req.url).searchParams, getPublicOrigin(req));
    if (!("asked" in checked)) return instead(checked);
    const { client, redirect, scopes } = checked.asked;
    const returns = new URL(redirect);
    const thisComputer = isLoopback(redirect);
    return Response.json({ name: client.name, returnsTo: thisComputer ? returns.hostname : returns.host, thisComputer, scopes }, { headers: NO_STORE });
  });

export const POST = (req: Request) =>
  withUser(req, async (userId) => {
    const { request, allow } = ((await req.json().catch(() => null)) ?? {}) as { request?: unknown; allow?: unknown };
    if (typeof request !== "string" || !Array.isArray(allow)) return Response.json({ refused: "unknown" }, { status: 400, headers: NO_STORE });
    const origin = getPublicOrigin(req);
    const checked = await checkRequest(new URLSearchParams(request), origin);
    if (!("asked" in checked)) return instead(checked);
    return Response.json({ to: await answerRequest(userId, checked.asked, allow, origin) }, { headers: NO_STORE });
  });
