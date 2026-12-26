import "server-only";
import { accountsOn, billingOff, unauthorized, userFromRequest } from "./billing";

/** Runs a route for the signed-in account: 503 while accounts are off, 401 without one, 500 when it fails. */
export async function withUser(req: Request, run: (userId: string) => Promise<Response>): Promise<Response> {
  try {
    if (!(await accountsOn())) return billingOff();
    // Throws when Supabase cannot say who this is (spec 16.2): that is the 500 below, never a 401.
    const user = await userFromRequest(req);
    return user ? await run(user.id) : unauthorized();
  } catch {
    return Response.json({ error: "server" }, { status: 500 });
  }
}
