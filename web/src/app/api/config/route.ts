// Public client configuration for accounts and billing (spec 11.4). The publishable key is safe to
// share; it only allows what row level security allows.
import { PLUS_PRODUCT_ID } from "@/engine/billing";
import { accountsReachable, billingEnabled, paymentsEnabled, publishableKey } from "@/lib/server/billing";
import { stripeEnabled } from "@/lib/server/stripe";

export const dynamic = "force-dynamic";

export async function GET() {
  if (!billingEnabled()) return Response.json({ billing: false });
  // Configured but down (for example a paused database): treat accounts as off so nothing is locked.
  if (!(await accountsReachable())) return Response.json({ billing: false, reason: "unreachable" });
  const accounts = { accounts: true, supabaseUrl: process.env.NEXT_PUBLIC_SUPABASE_URL ?? process.env.SUPABASE_URL, supabaseKey: publishableKey() };
  // `billing` means Plus is for sale (spec 24). Clients that read only `billing` (older iOS builds)
  // then keep everything unlocked; newer clients turn accounts on from `accounts`.
  if (!paymentsEnabled()) return Response.json({ billing: false, ...accounts });
  return Response.json({ billing: true, ...accounts, appleProductId: PLUS_PRODUCT_ID, stripe: stripeEnabled() });
}
