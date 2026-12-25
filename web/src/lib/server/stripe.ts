import "server-only";
// Web payments for OpenStudy Plus (spec 11.5): Stripe Checkout in subscription mode with a 7-day
// trial, the billing portal, and the webhook that keeps the entitlement current.
import Stripe from "stripe";
import { STRIPE_LOOKUP_KEY, TRIAL_DAYS } from "@/engine/billing";

export function stripeEnabled(): boolean {
  return !!process.env.STRIPE_SECRET_KEY;
}

let client: Stripe | null = null;
export function stripe(): Stripe {
  client ??= new Stripe(process.env.STRIPE_SECRET_KEY!);
  return client;
}

/** The $10/month price, found by lookup key and created on first use. */
export async function plusPrice(): Promise<string> {
  const found = await stripe().prices.list({ lookup_keys: [STRIPE_LOOKUP_KEY], active: true, limit: 1 });
  if (found.data[0]) return found.data[0].id;
  const price = await stripe().prices.create({
    currency: "usd",
    unit_amount: 1000,
    recurring: { interval: "month" },
    lookup_key: STRIPE_LOOKUP_KEY,
    product_data: { name: "OpenStudy Plus" },
  });
  return price.id;
}

/** How long a Checkout page takes payment (spec 24): 31 minutes, so it never falls under Stripe's 30-minute minimum. */
export const CHECKOUT_LIFE_S = 31 * 60;

/**
 * The account's one Stripe customer, made before its first Checkout. Two Checkouts opened side by side
 * then belong to the same customer, so every plan of the account is in the one list the webhook reads
 * (spec 11.5). Stripe keeps the key for at least a day, far longer than a Checkout page takes payment.
 */
async function newCustomer(userId: string, email?: string): Promise<string> {
  // Stripe refuses a key that comes back with other details, so the email, which can change, is set after.
  const { id } = await stripe().customers.create({ metadata: { user_id: userId } }, { idempotencyKey: `customer-${userId}` });
  if (email) await stripe().customers.update(id, { email });
  return id;
}

export async function checkoutUrl(opts: { userId: string; email?: string; customer?: string | null; origin: string; trial: boolean }): Promise<string> {
  const customer = opts.customer ?? (await newCustomer(opts.userId, opts.email));
  const session = await stripe().checkout.sessions.create({
    mode: "subscription",
    line_items: [{ price: await plusPrice(), quantity: 1 }],
    client_reference_id: opts.userId,
    customer,
    subscription_data: { metadata: { user_id: opts.userId }, ...(opts.trial ? { trial_period_days: TRIAL_DAYS } : {}) },
    metadata: { user_id: opts.userId },
    allow_promotion_codes: true,
    // Close to Stripe's shortest life (not its default 24 hours): once Plus is switched off sale, a
    // Checkout page already open stops taking payment soon after (spec 24).
    expires_at: Math.floor(Date.now() / 1000) + CHECKOUT_LIFE_S,
    success_url: `${opts.origin}/app/profile?plus=started`,
    cancel_url: `${opts.origin}/app/plus?canceled=1`,
  });
  return session.url!;
}

export async function portalUrl(customer: string, origin: string): Promise<string> {
  const session = await stripe().billingPortal.sessions.create({ customer, return_url: `${origin}/app/profile` });
  return session.url;
}

export async function cancelStripeSubscriptions(customer: string): Promise<void> {
  if (!stripeEnabled()) return;
  const subs = await stripe().subscriptions.list({ customer, status: "all", limit: 20 });
  for (const s of subs.data) if (!["canceled", "incomplete_expired"].includes(s.status)) await stripe().subscriptions.cancel(s.id);
}

/** Origin for Stripe redirects: the request's own origin (works for localhost, previews and production). */
export function originOf(req: Request): string {
  return new URL(req.url).origin;
}
