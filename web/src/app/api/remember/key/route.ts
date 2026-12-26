// The signed-in account's assistant key (spec 43): GET says whether there is one (never the key
// itself), POST makes a new one and returns it once (the old one stops working), PATCH lets it read the
// account's pages and write lessons or stops that (spec 54.4), DELETE removes it.
import { NO_STORE } from "@/lib/server/http";
import { keyInfo, letKeyStudy, makeKey, removeKey } from "@/lib/server/remember";
import { withUser } from "@/lib/server/with-user";

export const dynamic = "force-dynamic";

export const GET = (req: Request) => withUser(req, async (id) => Response.json({ key: await keyInfo(id) }, { headers: NO_STORE }));
export const POST = (req: Request) => withUser(req, async (id) => Response.json(await makeKey(id), { headers: NO_STORE }));
export const PATCH = (req: Request) =>
  withUser(req, async (id) => {
    const { canStudy } = ((await req.json().catch(() => null)) ?? {}) as { canStudy?: unknown };
    if (typeof canStudy !== "boolean") return Response.json({ error: "can_study" }, { status: 400 });
    if (!(await letKeyStudy(id, canStudy))) return Response.json({ error: "no_key" }, { status: 404 });
    return Response.json({ canStudy }, { headers: NO_STORE });
  });
export const DELETE = (req: Request) =>
  withUser(req, async (id) => {
    await removeKey(id);
    return Response.json({ removed: true }, { headers: NO_STORE });
  });
