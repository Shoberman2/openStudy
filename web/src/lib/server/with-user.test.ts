import { beforeEach, describe, expect, it, vi } from "vitest";

const say = { on: true, user: async (): Promise<{ id: string } | null> => ({ id: "u1" }) };
vi.mock("./billing", () => ({
  accountsOn: async () => say.on,
  billingOff: () => Response.json({ error: "billing_off" }, { status: 503 }),
  unauthorized: () => Response.json({ error: "unauthorized" }, { status: 401 }),
  userFromRequest: () => say.user(),
}));
const { withUser } = await import("./with-user");
const ask = (run = async (id: string) => Response.json({ id })) => withUser(new Request("https://openstudy.test/"), run);

describe("a route for the signed-in account", () => {
  beforeEach(() => Object.assign(say, { on: true, user: async () => ({ id: "u1" }) }));

  it("runs for whoever is signed in, and for nobody else", async () => {
    expect(await (await ask()).json()).toEqual({ id: "u1" });
    say.user = async () => null;
    expect((await ask()).status).toBe(401);
    say.on = false;
    expect((await ask()).status).toBe(503);
  });

  it("answers 500, never 401, when Supabase cannot say who it is or the route fails (spec 16.2)", async () => {
    say.user = async () => Promise.reject(new Error("throttled"));
    expect((await ask()).status).toBe(500);
    say.user = async () => ({ id: "u1" });
    expect((await ask(async () => Promise.reject(new Error("no database")))).status).toBe(500);
  });
});
