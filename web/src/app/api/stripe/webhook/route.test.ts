import { beforeEach, describe, expect, it, vi } from "vitest";
import { entitlementFor, type EntitlementRow } from "@/engine/billing";
import { billedOnWeb } from "@/engine/profile";

// A made-up Stripe and a made-up entitlements table. No account, no key, no network.
type Sub = { id: string; status: string; customer: string; created: number; cancel_at_period_end: boolean; cancel_at?: number | null; metadata: { user_id?: string }; items: { data: { current_period_end: number }[] } };
type Message = { type: string; data: { object: unknown } };
const inJanuary = 1_800_000_000;
const sub = (over: Partial<Sub> = {}): Sub => ({
  id: "sub_1", status: "active", customer: "cus_1", created: 1, cancel_at_period_end: false, metadata: { user_id: "user-1" }, items: { data: [{ current_period_end: inJanuary }] }, ...over,
});
let atStripe: Sub[] = [];
let unlisted: Sub[] = [];
let stripeDown = false;
let customerGone = false;
let onWrite: (() => void) | null = null;
let table = new Map<string, EntitlementRow>();

const missing = () => Object.assign(new Error("No such object"), { code: "resource_missing" });

vi.mock("@/lib/server/stripe", () => ({
  stripeEnabled: () => true,
  stripe: () => ({
    webhooks: {
      constructEventAsync: async (body: string, sig: string) => {
        if (sig !== "good") throw new Error("bad signature");
        return JSON.parse(body) as Message;
      },
    },
    subscriptions: {
      list: async ({ customer, limit }: { customer: string; limit: number }) => {
        if (stripeDown) throw new Error("stripe is down");
        if (customerGone) throw missing();
        const all = atStripe.filter((s) => s.customer === customer);
        return { data: structuredClone(all.slice(0, limit)), has_more: all.length > limit };
      },
      retrieve: async (id: string) => {
        if (stripeDown) throw new Error("stripe is down");
        const found = [...atStripe, ...unlisted].find((s) => s.id === id);
        if (!found) throw missing();
        return structuredClone(found);
      },
    },
  }),
}));
vi.mock("@/lib/server/billing", () => ({
  billingEnabled: () => true,
  billingOff: () => Response.json({ error: "billing_off" }, { status: 503 }),
  userIdBy: async (_column: string, customer: string) => [...table.values()].find((r) => r.stripe_customer_id === customer)?.user_id ?? null,
  writeRow: async (row: EntitlementRow) => {
    table.set(row.user_id, row);
    const then = onWrite;
    onWrite = null;
    then?.();
    return true;
  },
}));

process.env.STRIPE_WEBHOOK_SECRET = "made-up";
const { POST } = await import("./route");
const send = (type: string, object: unknown, sig = "good") =>
  POST(new Request("https://openstudy.test/api/stripe/webhook", { method: "POST", headers: { "stripe-signature": sig }, body: JSON.stringify({ type, data: { object } }) }));

describe("the Stripe webhook (spec 11.5)", () => {
  beforeEach(() => {
    atStripe = [];
    unlisted = [];
    stripeDown = false;
    customerGone = false;
    onWrite = null;
    table = new Map();
  });

  it("keeps a canceled plan canceled when an older message arrives later", async () => {
    const before = sub();
    atStripe = [sub({ cancel_at_period_end: true })];
    await send("customer.subscription.updated", atStripe[0]);
    expect(table.get("user-1")?.status).toBe("canceled");
    expect((await send("customer.subscription.updated", before)).status).toBe(200);
    expect(table.get("user-1")?.status).toBe("canceled");
  });

  // On the plans Checkout makes, the billing portal leaves `cancel_at_period_end` false and sets `cancel_at`.
  it("keeps a plan canceled in the billing portal canceled when an older message arrives later", async () => {
    for (const status of ["active", "trialing"]) {
      table = new Map();
      atStripe = [sub({ status, cancel_at: inJanuary })];
      await send("customer.subscription.updated", atStripe[0]);
      expect(table.get("user-1")?.status).toBe("canceled");
      expect((await send("customer.subscription.updated", sub({ status }))).status).toBe(200);
      expect(table.get("user-1")?.status).toBe("canceled");
      // An older bill can still be open, so the way to the billing portal stays.
      expect(billedOnWeb(entitlementFor(table.get("user-1")!, null, []))).toBe(true);
    }
  });

  it("counts a plan as canceled only when Stripe showed every plan of the customer", async () => {
    const canceled = sub({ cancel_at: inJanuary });
    const ended = (n: number) => Array.from({ length: n }, (_, i) => sub({ id: `sub_ended_${i}`, status: "canceled", created: 0 }));
    for (const [plans, status] of [
      [[canceled, ...ended(99)], "canceled"],
      [[canceled, ...ended(98), sub({ id: "sub_old", created: 0 })], "active"],
      [[canceled, ...ended(99), sub({ id: "sub_old", created: 0 })], "active"],
    ] as const) {
      table = new Map();
      atStripe = [...plans];
      expect((await send("customer.subscription.updated", canceled)).status).toBe(200);
      expect(table.get("user-1")?.status, `${plans.length} plans`).toBe(status);
    }
  });

  // The older plan ends or renews in January. The newer one, canceled in the billing portal, is paid until February.
  it("keeps the paid days, and says the plan is running, while another plan can still charge", async () => {
    const inFebruary = inJanuary + 30 * 86_400;
    const newer = sub({ id: "sub_new", created: 2, cancel_at: inFebruary, items: { data: [{ current_period_end: inFebruary }] } });
    const renews_at = new Date(inFebruary * 1000).toISOString();
    for (const older of [sub(), sub({ status: "trialing" }), sub({ status: "past_due" }), sub({ status: "past_due", cancel_at: inJanuary }), sub({ status: "unpaid" }), sub({ status: "paused" })]) {
      table = new Map();
      atStripe = [newer, older];
      expect((await send("customer.subscription.updated", newer)).status).toBe(200);
      expect(table.get("user-1"), older.status).toMatchObject({ status: "active", renews_at });
    }
    for (const older of [sub({ status: "canceled" }), sub({ cancel_at: inJanuary })]) {
      table = new Map();
      atStripe = [newer, older];
      expect((await send("customer.subscription.updated", older)).status).toBe(200);
      expect(table.get("user-1")).toMatchObject({ status: "canceled", renews_at });
    }
  });

  it("keeps an ended plan ended when an older message arrives later", async () => {
    const before = sub();
    atStripe = [sub({ status: "canceled" })];
    await send("customer.subscription.deleted", atStripe[0]);
    expect(table.get("user-1")?.status).toBe("expired");
    await send("customer.subscription.updated", before);
    expect(table.get("user-1")?.status).toBe("expired");
  });

  it("does not switch off a new plan when the old, unpaid one ends", async () => {
    const old = sub({ id: "sub_old", status: "canceled", created: 1 });
    atStripe = [old, sub({ id: "sub_new", created: 2 })];
    await send("customer.subscription.deleted", old);
    expect(table.get("user-1")?.status).toBe("active");
  });

  it("saves the newest state when a cancellation lands while a message is being saved", async () => {
    atStripe = [sub()];
    onWrite = () => (atStripe = [sub({ cancel_at_period_end: true })]);
    await send("customer.subscription.updated", sub());
    expect(table.get("user-1")?.status).toBe("canceled");
  });

  it("ends a plan Stripe no longer has, whatever the message says", async () => {
    for (const status of ["active", "trialing", "canceled"]) {
      table = new Map();
      expect((await send("customer.subscription.updated", sub({ status }))).status).toBe(200);
      expect(table.get("user-1")?.status).toBe("expired");
    }
    customerGone = true;
    table = new Map();
    await send("customer.subscription.deleted", sub());
    expect(table.get("user-1")?.status).toBe("expired");
  });

  it("asks for the subscription by its id when Stripe lists none", async () => {
    unlisted = [sub({ cancel_at_period_end: true })];
    await send("customer.subscription.updated", sub());
    expect(table.get("user-1")?.status).toBe("canceled");
  });

  it("asks Stripe to send the message again when Stripe can't be read, and saves nothing", async () => {
    stripeDown = true;
    expect((await send("customer.subscription.updated", sub())).status).toBe(500);
    expect((await send("checkout.session.completed", { mode: "subscription", subscription: "sub_1", client_reference_id: "user-1" })).status).toBe(500);
    expect(table.size).toBe(0);
  });

  it("starts a plan from a finished checkout", async () => {
    atStripe = [sub({ metadata: {} })];
    expect((await send("checkout.session.completed", { mode: "subscription", subscription: "sub_1", client_reference_id: "user-1" })).status).toBe(200);
    expect(table.get("user-1")).toMatchObject({ status: "active", stripe_customer_id: "cus_1" });
  });

  it("refuses a message without a good signature", async () => {
    atStripe = [sub()];
    expect((await send("customer.subscription.updated", sub(), "forged")).status).toBe(400);
    expect(table.size).toBe(0);
  });
});
