// The site's routes that an assistant and the consent page call, by their address and without a server,
// for tests of the whole way from "connect" to "disconnected".
import * as resource from "@/app/.well-known/oauth-protected-resource/[[...path]]/route";
import * as authorization from "@/app/.well-known/oauth-authorization-server/route";
import * as authorize from "@/app/api/oauth/authorize/route";
import * as connected from "@/app/api/oauth/connected/route";
import * as register from "@/app/api/oauth/register/route";
import * as revoke from "@/app/api/oauth/revoke/route";
import * as token from "@/app/api/oauth/token/route";
import * as remember from "@/app/api/remember/route";
import * as waiting from "@/app/api/study/waiting/route";
import * as mcp from "@/app/mcp/route";

type Handlers = Record<string, unknown>;
const ROUTES: Record<string, Handlers> = {
  "/.well-known/oauth-authorization-server": authorization,
  "/api/oauth/authorize": authorize,
  "/api/oauth/connected": connected,
  "/api/oauth/register": register,
  "/api/oauth/revoke": revoke,
  "/api/oauth/token": token,
  "/api/remember": remember,
  "/api/study/waiting": waiting,
  "/mcp": mcp,
};

/** Works like fetch, for this site only. */
export async function site(input: string | URL | Request, init?: RequestInit): Promise<Response> {
  const req = new Request(input, init);
  const { pathname } = new URL(req.url);
  const route = ROUTES[pathname] ?? (/^\/\.well-known\/oauth-protected-resource(\/|$)/.test(pathname) ? resource : null);
  if (!route) return new Response(null, { status: 404 });
  const handler = route[req.method] as ((req: Request) => Promise<Response> | Response) | undefined;
  return handler ? handler(req) : new Response(null, { status: 405 });
}
