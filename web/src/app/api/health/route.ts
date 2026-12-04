import { billingEnabled } from "@/lib/server/billing";
import { aiEnabled } from "@/lib/server/claude";
import { localNotesEnabled } from "@/lib/server/notes";

export const dynamic = "force-dynamic";

export async function GET(req: Request) {
  // `account`: AI here needs a signed-in account (spec 30), so a signed-out browser sends nothing.
  return Response.json({ ai: aiEnabled(), notes: localNotesEnabled(req.headers.get("host")), account: billingEnabled() });
}
