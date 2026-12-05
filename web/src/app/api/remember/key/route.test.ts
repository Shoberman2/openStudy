import { beforeEach, describe, expect, it, vi } from "vitest";

let on = true;
let user: { id: string } | null = { id: "user-1" };
const keys = new Map<string, { createdAt: string; lastUsedAt: string | null }>();
vi.mock("@/lib/server/billing", () => ({
  accountsOn: async () => on,
  billingOff: () => Response.json({ error: "billing_off" }, { status: 503 }),
  unauthorized: () => Response.json({ error: "unauthorized" }, { status: 401 }),
  userFromRequest: async () => user,
}));
vi.mock("@/lib/server/remember", () => ({
  keyInfo: async (id: string) => keys.get(id) ?? null,
  makeKey: async (id: string) => {
    keys.set(id, { createdAt: "2026-12-04T22:00:00.000Z", lastUsedAt: null });
    return { key: `osr_new-for-${id}`, createdAt: "2026-12-04T22:00:00.000Z" };
  },
  removeKey: async (id: string) => void keys.delete(id),
}));

const { GET, POST, DELETE } = await import("./route");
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
    expect(info).toEqual({ key: { createdAt: "2026-12-04T22:00:00.000Z", lastUsedAt: null } });
    expect(JSON.stringify(info)).not.toContain("osr_");
    expect(await (await DELETE(req())).json()).toEqual({ removed: true });
    expect(await (await GET(req())).json()).toEqual({ key: null });
  });
});
