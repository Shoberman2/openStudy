// The signed-in account's assistant key (spec 43): GET says whether there is one (never the key
// itself), POST makes a new one and returns it once (the old one stops working), DELETE removes it.
import { accountsOn, billingOff, unauthorized, userFromRequest } from "@/lib/server/billing";
import { keyInfo, makeKey, removeKey } from "@/lib/server/remember";

export const dynamic = "force-dynamic";

async function withUser(req: Request, run: (userId: string) => Promise<Response>): Promise<Response> {
  if (!(await accountsOn())) return billingOff();
  const user = await userFromRequest(req);
  if (!user) return unauthorized();
  try {
    return await run(user.id);
  } catch {
    return Response.json({ error: "server" }, { status: 500 });
  }
}

const noStore = { "cache-control": "no-store" };

export const GET = (req: Request) => withUser(req, async (id) => Response.json({ key: await keyInfo(id) }, { headers: noStore }));
export const POST = (req: Request) => withUser(req, async (id) => Response.json(await makeKey(id), { headers: noStore }));
export const DELETE = (req: Request) =>
  withUser(req, async (id) => {
    await removeKey(id);
    return Response.json({ removed: true }, { headers: noStore });
  });
