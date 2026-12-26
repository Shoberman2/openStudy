import { beforeEach, describe, expect, it, vi } from "vitest";

let on = true;
let user: { id: string } | null = { id: "user-1" };
const keys = new Map<string, { createdAt: string; lastUsedAt: string | null; canStudy: boolean }>();
vi.mock("@/lib/server/billing", () => ({
  accountsOn: async () => on,
  billingOff: () => Response.json({ error: "billing_off" }, { status: 503 }),
  unauthorized: () => Response.json({ error: "unauthorized" }, { status: 401 }),
  userFromRequest: async () => user,
}));
vi.mock("@/lib/server/remember", () => ({
  keyInfo: async (id: string) => keys.get(id) ?? null,
  makeKey: async (id: string) => {
    keys.set(id, { createdAt: "2026-12-04T22:00:00.000Z", lastUsedAt: null, canStudy: false });
    return { key: `osr_new-for-${id}`, createdAt: "2026-12-04T22:00:00.000Z" };
  },
  removeKey: async (id: string) => void keys.delete(id),
  letKeyStudy: async (id: string, on: boolean) => {
    const key = keys.get(id);
    if (key) key.canStudy = on;
    return !!key;
  },
}));

const { GET, POST, PATCH, DELETE } = await import("./route");
const req = () => new Request("https://openstudy.test/api/remember/key", { headers: { authorization: "Bearer session" } });

describe("the account's assistant key (spec 43)", () => {
  beforeEach(() => {
    on = true;
    user = { id: "user-1" };
    keys.clear();
  });

  it("needs accounts and a signed-in user", async () => {
    on = false;
    expect((await GET(req())).status).toBe(503);
    on = true;
    user = null;
    expect((await POST(req())).status).toBe(401);
    expect(keys.size).toBe(0);
  });

  it("makes a key, shows it once, then only says when it was made; removes it", async () => {
    expect(await (await GET(req())).json()).toEqual({ key: null });
    const made = await POST(req());
    expect(made.headers.get("cache-control")).toBe("no-store");
    expect(await made.json()).toEqual({ key: "osr_new-for-user-1", createdAt: "2026-12-04T22:00:00.000Z" });
    const info = await (await GET(req())).json();
    expect(info).toEqual({ key: { createdAt: "2026-12-04T22:00:00.000Z", lastUsedAt: null, canStudy: false } });
    expect(JSON.stringify(info)).not.toContain("osr_");
    expect(await (await DELETE(req())).json()).toEqual({ removed: true });
    expect(await (await GET(req())).json()).toEqual({ key: null });
  });

  it("lets the key read pages and write lessons, or stops it, only for its owner and only with a clear answer (spec 54.4)", async () => {
    const patch = (body: string) => PATCH(new Request("https://openstudy.test/api/remember/key", { method: "PATCH", headers: { authorization: "Bearer session" }, body }));
    expect((await patch('{"canStudy":true}')).status).toBe(404);
    await POST(req());
    expect(await (await patch('{"canStudy":true}')).json()).toEqual({ canStudy: true });
    expect(keys.get("user-1")?.canStudy).toBe(true);
    for (const body of ['{"canStudy":"yes"}', "{}", "null", "not json"]) expect((await patch(body)).status).toBe(400);
    expect(keys.get("user-1")?.canStudy).toBe(true);
    expect(await (await patch('{"canStudy":false}')).json()).toEqual({ canStudy: false });
    user = null;
    expect((await patch('{"canStudy":true}')).status).toBe(401);
    expect(keys.get("user-1")?.canStudy).toBe(false);
  });
});
