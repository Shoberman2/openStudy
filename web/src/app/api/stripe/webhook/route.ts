// Stripe webhook (spec 11.5): signature verified with STRIPE_WEBHOOK_SECRET, then the
// customer's subscription, as Stripe has it now, is written to the account's entitlement.
import type Stripe from "stripe";
import { currentSubscription, stripeRow } from "@/engine/billing";
import { billingEnabled, billingOff, userIdBy, writeRow } from "@/lib/server/billing";
import { stripe, stripeEnabled } from "@/lib/server/stripe";

export const dynamic = "force-dynamic";

async function userFor(sub: Stripe.Subscription): Promise<string | null> {
  const fromMeta = sub.metadata?.user_id;
  if (fromMeta) return fromMeta;
  const customer = typeof sub.customer === "string" ? sub.customer : sub.customer.id;
  return userIdBy("stripe_customer_id", customer);
}

const rowFor = (userId: string, sub: Stripe.Subscription) => stripeRow(userId, sub as unknown as Parameters<typeof stripeRow>[1]);

/** What Stripe answers, or null when it has no such thing. Any other failure is passed on. */
const orMissing = <T>(ask: Promise<T>): Promise<T | null> =>
  ask.catch((e: { code?: string }) => {
    if (e.code === "resource_missing") return null;
    throw e;
  });

/**
 * The customer's deciding subscription, as Stripe has it now. The message never stands in for it:
 * when Stripe lists none, the one it is about is asked for by id, and one Stripe no longer has is over.
 */
async function readCurrent(seen: Stripe.Subscription): Promise<Stripe.Subscription> {
  const customer = typeof seen.customer === "string" ? seen.customer : seen.customer.id;
  const listed = await orMissing(stripe().subscriptions.list({ customer, status: "all", limit: 100 }));
  const now = currentSubscription(listed?.data ?? [], listed?.has_more) ?? (await orMissing(stripe().subscriptions.retrieve(seen.id)));
  return now ?? { ...seen, status: "canceled" };
}

/**
 * Stripe does not promise the order of its messages, so a message only says that something changed:
 * the state inside it can be older than the one already saved. Two messages can also be handled at
 * the same moment, so the state is read again after saving, until what is saved is what Stripe has.
 */
async function saveCurrent(userId: string, seen: Stripe.Subscription): Promise<void> {
  let saved = "";
  for (let tries = 0; tries < 4; tries++) {
    const row = rowFor(userId, await readCurrent(seen));
    if (JSON.stringify(row) === saved) return;
    await writeRow(row);
    saved = JSON.stringify(row);
  }
  throw new Error("subscription kept changing");
}

export async function POST(req: Request) {
  const secret = process.env.STRIPE_WEBHOOK_SECRET;
  // Recorded while accounts are on, even when Plus is not for sale: a renewal, cancellation or a
  // checkout finished after the switch-off is never lost (spec 24).
  if (!billingEnabled() || !stripeEnabled() || !secret) return billingOff();
  const sig = req.headers.get("stripe-signature");
  if (!sig) return Response.json({ error: "bad_request" }, { status: 400 });
  let event: Stripe.Event;
  try {
    event = await stripe().webhooks.constructEventAsync(await req.text(), sig, secret);
  } catch {
    return Response.json({ error: "bad_signature" }, { status: 400 });
  }
  try {
    let sub: Stripe.Subscription | null = null;
    if (event.type === "checkout.session.completed") {
      const s = event.data.object;
      if (s.mode === "subscription" && s.subscription) {
        sub = await stripe().subscriptions.retrieve(typeof s.subscription === "string" ? s.subscription : s.subscription.id);
        if (!sub.metadata?.user_id && s.client_reference_id) sub.metadata = { ...sub.metadata, user_id: s.client_reference_id };
      }
    } else if (event.type === "customer.subscription.created" || event.type === "customer.subscription.updated" || event.type === "customer.subscription.deleted") {
      sub = event.data.object;
    }
    if (!sub) return Response.json({ ok: true });
    const userId = await userFor(sub);
    if (!userId) return Response.json({ ok: true });
    await saveCurrent(userId, sub);
  } catch (e) {
    // 23503: the account is gone. Anything else answers with an error, so Stripe sends the message again.
    if ((e as { code?: string }).code !== "23503") return Response.json({ error: "server" }, { status: 500 });
  }
  return Response.json({ ok: true });
}
