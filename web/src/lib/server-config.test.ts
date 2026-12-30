import { afterEach, describe, expect, it, vi } from "vitest";
import { CONFIG_MAX_AGE, readConfig, serverConfig } from "./auth";
import { needsPlus, type AccountState } from "./account";

describe("accounts without payments (spec 24)", () => {
  it("reads accounts and payments from /api/config, including older servers", () => {
    expect(readConfig({ billing: false })).toEqual({ accounts: false, payments: false });
    expect(readConfig({ billing: false, accounts: true })).toEqual({ accounts: true, payments: false });
    expect(readConfig({ billing: true, accounts: true })).toEqual({ accounts: true, payments: true });
    // A server from before the switch sends only `billing: true` for accounts with payments.
    expect(readConfig({ billing: true })).toEqual({ accounts: true, payments: true });
  });

  it("never asks for Plus while it is not for sale", () => {
    const signedOut: AccountState = { billing: "on", plus: false, signedIn: false, entitlement: { active: false, status: "none" } };
    expect(needsPlus(signedOut)).toBe(false);
    expect(needsPlus({ ...signedOut, signedIn: true, email: "a@b.c" })).toBe(false);
    expect(needsPlus({ ...signedOut, plus: true })).toBe(true);
    expect(needsPlus({ ...signedOut, plus: true, entitlement: { active: true, status: "active" } })).toBe(false);
    expect(needsPlus({ ...signedOut, billing: "off" })).toBe(false);
    expect(needsPlus(null)).toBe(false);
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.useRealTimers();
  });

  it("a tab left open asks again after 5 minutes, or at once when asked to", async () => {
    vi.useFakeTimers({ now: new Date("2026-12-04T10:00:00Z") });
    const answers = [{ billing: true, accounts: true }, { billing: false, accounts: true }, { billing: false, accounts: true }];
    const fetchMock = vi.fn(async () => new Response(JSON.stringify(answers.shift())));
    vi.stubGlobal("fetch", fetchMock);
    vi.stubGlobal("localStorage", { getItem: () => null, setItem: () => undefined, removeItem: () => undefined });
    // Past any answer an earlier test left behind.
    vi.setSystemTime(Date.now() + CONFIG_MAX_AGE + 1);
    expect(await serverConfig()).toEqual({ accounts: true, payments: true });
    expect(await serverConfig()).toEqual({ accounts: true, payments: true });
    expect(fetchMock).toHaveBeenCalledTimes(1);
    vi.setSystemTime(Date.now() + CONFIG_MAX_AGE + 1);
    expect(await serverConfig()).toEqual({ accounts: true, payments: false });
    expect(await serverConfig(0)).toEqual({ accounts: true, payments: false });
    expect(fetchMock).toHaveBeenCalledTimes(3);
  });

  it("an older answer never replaces the newer payments setting kept for offline use", async () => {
    vi.useFakeTimers({ now: new Date("2026-12-04T12:00:00Z") });
    const store = new Map<string, string>();
    vi.stubGlobal("localStorage", { getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => void store.set(k, v), removeItem: (k: string) => void store.delete(k) });
    let releaseOld!: (r: Response) => void;
    const responses = [new Promise<Response>((r) => (releaseOld = r)), Promise.resolve(new Response(JSON.stringify({ billing: false, accounts: true })))];
    vi.stubGlobal("fetch", vi.fn(() => responses.shift()!));
    vi.setSystemTime(Date.now() + CONFIG_MAX_AGE + 1);
    const older = serverConfig(0);
    vi.setSystemTime(Date.now() + 1000);
    expect(await serverConfig(0)).toEqual({ accounts: true, payments: false });
    releaseOld(new Response(JSON.stringify({ billing: true, accounts: true })));
    await older;
    expect(JSON.parse(store.get("openstudy.payments")!)).toMatchObject({ p: false });
  });

  // Each of these starts from a fresh module: no answer this tab saw before.
  const fresh = async (now: string, store = new Map<string, string>()) => {
    vi.resetModules();
    vi.useFakeTimers({ now: new Date(now) });
    vi.stubGlobal("localStorage", { getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => void store.set(k, v), removeItem: (k: string) => void store.delete(k) });
    return { auth: await import("./auth"), account: await import("./account"), store };
  };
  const answer = (c: object) => Promise.resolve(new Response(JSON.stringify(c)));

  it("a failed refresh never confirms an old for-sale answer", async () => {
    const { account } = await fresh("2026-12-04T13:00:00Z");
    const responses = [answer({ billing: true, accounts: true }), Promise.resolve(new Response("down", { status: 502 }))];
    vi.stubGlobal("fetch", vi.fn(() => responses.shift()!));
    // The cached answer says for sale; asked again, the server fails.
    expect(await account.plusForSaleNow()).toBe(false);
  });

  it("an answer that a newer one replaced does not lock its caller", async () => {
    const { auth, store } = await fresh("2026-12-04T14:00:00Z");
    let releaseOld!: (r: Response) => void;
    const responses = [new Promise<Response>((r) => (releaseOld = r)), answer({ billing: false, accounts: true })];
    vi.stubGlobal("fetch", vi.fn(() => responses.shift()!));
    const older = auth.forSaleAnswer();
    expect(await auth.forSaleAnswer()).toBe(false);
    releaseOld(new Response(JSON.stringify({ billing: true, accounts: true })));
    expect(await older).toBe(false);
    expect(JSON.parse(store.get("openstudy.payments")!)).toMatchObject({ p: false });
    // With storage unavailable, this tab still keeps the newer answer.
    const { auth: auth2 } = await fresh("2026-12-04T14:30:00Z");
    vi.stubGlobal("localStorage", { getItem: () => { throw new Error("blocked"); }, setItem: () => { throw new Error("blocked"); }, removeItem: () => undefined });
    let releaseOld2!: (r: Response) => void;
    const responses2 = [new Promise<Response>((r) => (releaseOld2 = r)), answer({ billing: false, accounts: true })];
    vi.stubGlobal("fetch", vi.fn(() => responses2.shift()!));
    const older2 = auth2.forSaleAnswer();
    expect(await auth2.forSaleAnswer()).toBe(false);
    releaseOld2(new Response(JSON.stringify({ billing: true, accounts: true })));
    expect(await older2).toBe(false);
  });

  it("two tabs asking in the same millisecond: free has the last word", async () => {
    const at = Date.parse("2026-12-04T15:00:00Z");
    const { auth, store } = await fresh("2026-12-04T15:00:00Z", new Map([["openstudy.payments", JSON.stringify({ p: false, at })]]));
    vi.stubGlobal("fetch", vi.fn(() => answer({ billing: true, accounts: true })));
    expect(await auth.forSaleAnswer()).toBe(false);
    expect(JSON.parse(store.get("openstudy.payments")!)).toEqual({ p: false, at });
    // Offline, the kept setting is free.
    vi.stubGlobal("fetch", vi.fn(() => Promise.reject(new TypeError("offline"))));
    expect(await auth.serverConfig(0)).toEqual({ accounts: true, payments: false });
  });

  it("offline, nothing is for sale, whatever was kept before (even the old \"1\")", async () => {
    const { auth, store } = await fresh("2026-12-04T16:00:00Z", new Map([["openstudy.payments", "1"]]));
    vi.stubGlobal("fetch", vi.fn(() => Promise.reject(new TypeError("offline"))));
    expect(await auth.serverConfig(0)).toEqual({ accounts: true, payments: false });
    expect(JSON.parse(store.get("openstudy.payments")!)).toMatchObject({ p: false });
  });

  it("a newer failed request outranks an older for-sale answer, in this tab and in others", async () => {
    const { auth, store } = await fresh("2026-12-04T17:00:00Z");
    let releaseOld!: (r: Response) => void;
    const responses = [new Promise<Response>((r) => (releaseOld = r)), Promise.resolve(new Response("down", { status: 502 }))];
    vi.stubGlobal("fetch", vi.fn(() => responses.shift()!));
    const older = auth.forSaleAnswer();
    expect(await auth.forSaleAnswer()).toBe(false);
    releaseOld(new Response(JSON.stringify({ billing: true, accounts: true })));
    expect(await older).toBe(false);
    // Another tab's failure, kept in storage, outranks this tab's older question too.
    const at = JSON.parse(store.get("openstudy.payments")!).at as number;
    const { auth: tabA } = await fresh("2026-12-04T17:00:00Z", new Map([["openstudy.payments", JSON.stringify({ p: false, at: at + 10 })]]));
    vi.stubGlobal("fetch", vi.fn(() => answer({ billing: true, accounts: true })));
    expect(await tabA.forSaleAnswer()).toBe(false);
  });

  it("locks on the live answer, never on the account's own flag", async () => {
    const { account } = await fresh("2026-12-04T18:00:00Z");
    vi.stubGlobal("fetch", vi.fn(() => answer({ billing: true, accounts: true })));
    const loadedFree: AccountState = { billing: "on", plus: false, signedIn: false, entitlement: { active: false, status: "none" } };
    expect(await account.needsPlusNow(loadedFree)).toBe(true);
    expect(await account.needsPlusNow({ ...loadedFree, entitlement: { active: true, status: "active" } })).toBe(false);
    expect(await account.needsPlusNow({ ...loadedFree, billing: "off" })).toBe(false);
  });

  it("a stalled /api/config counts as free after a few seconds, so a free action never waits on it", async () => {
    const { auth, account } = await fresh("2026-12-04T19:00:00Z");
    const ctl = new AbortController();
    const timeout = vi.spyOn(AbortSignal, "timeout").mockReturnValue(ctl.signal);
    vi.stubGlobal(
      "fetch",
      vi.fn((_: string, init: RequestInit) => new Promise<Response>((_res, rej) => init.signal!.addEventListener("abort", () => rej(new Error("timeout"))))),
    );
    const loadedFree: AccountState = { billing: "on", plus: false, signedIn: false, entitlement: { active: false, status: "none" } };
    const pending = account.needsPlusNow(loadedFree);
    expect(timeout).toHaveBeenCalledWith(auth.CONFIG_TIMEOUT);
    ctl.abort();
    expect(await pending).toBe(false);
    timeout.mockRestore();
  });

  it("back online, a free answer from a failed request is not believed", async () => {
    const { account } = await fresh("2026-12-04T20:00:00Z");
    const responses = [Promise.reject(new Error("offline")), answer({ billing: true, accounts: true }), answer({ billing: true, accounts: true })];
    vi.stubGlobal("fetch", vi.fn(() => responses.shift()!));
    expect(await account.plusForSaleNow()).toBe(false);
    // Within 5 minutes the cached (failed, so free) answer is used...
    expect(await account.plusForSaleNow()).toBe(false);
    // ...unless the browser just came back online.
    expect(await account.plusForSaleNow(true)).toBe(true);
  });

  it("the delete confirmation names Apple only for an App Store subscription that still renews", async () => {
    const { renewsWithApple } = await import("@/engine/profile");
    expect(renewsWithApple({ active: true, status: "active", source: "apple" })).toBe(true);
    expect(renewsWithApple({ active: true, status: "trialing", source: "apple" })).toBe(true);
    expect(renewsWithApple({ active: true, status: "canceled", source: "apple" })).toBe(false);
    expect(renewsWithApple({ active: false, status: "expired", source: "apple" })).toBe(false);
    expect(renewsWithApple({ active: true, status: "active", source: "stripe" })).toBe(false);
  });

  it("a web subscription that still renews keeps Manage subscription, for sale or not", async () => {
    const { renewsOnWeb } = await import("@/engine/profile");
    expect(renewsOnWeb({ active: true, status: "active", source: "stripe" })).toBe(true);
    expect(renewsOnWeb({ active: true, status: "past_due", source: "stripe" })).toBe(true);
    expect(renewsOnWeb({ active: true, status: "canceled", source: "stripe" })).toBe(false);
    expect(renewsOnWeb({ active: true, status: "active", source: "apple" })).toBe(false);
    expect(renewsOnWeb({ active: true, status: "comp", source: "comp" })).toBe(false);
  });

  it("a canceled web subscription keeps Manage subscription until it ends", async () => {
    const { billedOnWeb } = await import("@/engine/profile");
    for (const status of ["trialing", "active", "past_due", "canceled"] as const) expect(billedOnWeb({ active: true, status, source: "stripe" })).toBe(true);
    expect(billedOnWeb({ active: false, status: "expired", source: "stripe" })).toBe(false);
    expect(billedOnWeb({ active: true, status: "canceled", source: "apple" })).toBe(false);
    expect(billedOnWeb({ active: true, status: "comp", source: "comp" })).toBe(false);
  });

  it("a Stripe Checkout page takes payment for about 30 minutes, never under Stripe's minimum, not its default 24 hours", async () => {
    vi.resetModules();
    const create = vi.fn(async (params: { expires_at?: number }) => ({ url: `https://checkout.example/s?e=${params.expires_at}` }));
    vi.doMock("stripe", () => ({
      default: class {
        prices = { list: async () => ({ data: [{ id: "price_1" }] }) };
        customers = { search: async () => ({ data: [] }), create: async () => ({ id: "cus_1" }) };
        checkout = { sessions: { create } };
      },
    }));
    vi.stubEnv("STRIPE_SECRET_KEY", "sk_test_probe");
    const { checkoutUrl, CHECKOUT_LIFE_S } = await import("./server/stripe");
    const before = Math.floor(Date.now() / 1000);
    await checkoutUrl({ userId: "u1", origin: "https://openstudy.example", trial: true });
    expect(CHECKOUT_LIFE_S).toBe(31 * 60);
    const at = create.mock.calls[0][0].expires_at!;
    // Stripe creates the session up to a second or two later; it must still be at least 30 minutes away.
    expect(at - (before + 2)).toBeGreaterThanOrEqual(30 * 60);
    expect(at - before).toBeLessThanOrEqual(CHECKOUT_LIFE_S + 2);
    vi.doUnmock("stripe");
    vi.unstubAllEnvs();
  });

  it("an account has one Stripe customer, however many Checkouts it opens", async () => {
    vi.resetModules();
    // Like Stripe: the same key gives the first customer back, and is refused when the details differ.
    // A key is forgotten after a day. Search finds a customer by its account id, but not in the first minute.
    const byKey = new Map<string, { id: string; asked: string }>();
    const findable: { id: string; created: number; email: string | null; metadata: { user_id: string } }[] = [];
    const update = vi.fn(async () => ({}));
    const create = vi.fn(async (params: { customer?: string; customer_email?: string }) => ({ url: `https://checkout.example/${params.customer}` }));
    vi.doMock("stripe", () => ({
      default: class {
        prices = { list: async () => ({ data: [{ id: "price_1" }] }) };
        customers = {
          search: async ({ query }: { query: string }) => ({ data: findable.filter((c) => query === `metadata["user_id"]:"${c.metadata.user_id}"`) }),
          create: async (params: object, { idempotencyKey }: { idempotencyKey: string }) => {
            const asked = JSON.stringify(params);
            const made = byKey.get(idempotencyKey) ?? { id: `cus_${byKey.size + 1}`, asked };
            if (made.asked !== asked) throw new Error("idempotency_error");
            byKey.set(idempotencyKey, made);
            return { id: made.id };
          },
          update,
        };
        checkout = { sessions: { create } };
      },
    }));
    vi.stubEnv("STRIPE_SECRET_KEY", "sk_test_probe");
    const { checkoutUrl } = await import("./server/stripe");
    const open = (userId: string, email: string, customer?: string) => checkoutUrl({ userId, email, customer, origin: "https://openstudy.example", trial: true });
    const side = await Promise.all([open("u1", "old@example.com"), open("u1", "new@example.com")]);
    expect(side).toEqual(["https://checkout.example/cus_1", "https://checkout.example/cus_1"]);
    expect(update).toHaveBeenLastCalledWith("cus_1", { email: "new@example.com" });
    expect(await open("u2", "two@example.com")).toBe("https://checkout.example/cus_2");
    expect(await open("u3", "three@example.com", "cus_saved")).toBe("https://checkout.example/cus_saved");
    expect(byKey.size).toBe(2);
    // The next day the key is gone. The customer made first is found again, also when there are two.
    byKey.clear();
    findable.push({ id: "cus_later", created: 20, email: null, metadata: { user_id: "u1" } }, { id: "cus_1", created: 10, email: "new@example.com", metadata: { user_id: "u1" } });
    update.mockClear();
    expect(await open("u1", "new@example.com")).toBe("https://checkout.example/cus_1");
    expect(byKey.size).toBe(0);
    expect(update).not.toHaveBeenCalled();
    expect(create.mock.calls.every(([params]) => !("customer_email" in params))).toBe(true);
    vi.doUnmock("stripe");
    vi.unstubAllEnvs();
  });

  it("the homepage offers a trial only when the server would sell Plus", async () => {
    const { paymentsEnabled } = await import("./server/billing");
    vi.stubEnv("OPENSTUDY_PAYMENTS", "1");
    vi.stubEnv("NEXT_PUBLIC_SUPABASE_URL", "");
    vi.stubEnv("SUPABASE_URL", "");
    expect(paymentsEnabled()).toBe(false);
    vi.unstubAllEnvs();
  });

  it("the welcome email offers Plus only while it is for sale", async () => {
    const { welcomeEmail } = await import("./server/mail");
    for (const plus of [true, false]) {
      const m = welcomeEmail(plus);
      expect(m.text.includes("$10") && m.html.includes("$10")).toBe(plus);
      expect(m.text.includes("Everything in OpenStudy is free.")).toBe(!plus);
    }
  });
});
