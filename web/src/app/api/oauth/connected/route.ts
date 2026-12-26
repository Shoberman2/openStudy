// The assistants connected to the signed-in account by signing in (spec 54.5): GET lists them, DELETE
// (?id=) disconnects one, which ends its access at once.
import { NO_STORE } from "@/lib/server/http";
import { connectedTo, disconnect } from "@/lib/server/oauth";
import { withUser } from "@/lib/server/with-user";

export const dynamic = "force-dynamic";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export const GET = (req: Request) => withUser(req, async (userId) => Response.json({ assistants: await connectedTo(userId) }, { headers: NO_STORE }));
export const DELETE = (req: Request) =>
  withUser(req, async (userId) => {
    const id = new URL(req.url).searchParams.get("id") ?? "";
    if (!UUID.test(id)) return Response.json({ error: "id" }, { status: 400 });
    await disconnect(userId, id);
    return Response.json({ disconnected: true }, { headers: NO_STORE });
  });
