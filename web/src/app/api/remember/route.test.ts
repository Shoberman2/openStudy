import { beforeEach, describe, expect, it, vi } from "vitest";

const saved: { userId: string; fact: unknown }[] = [];
const keys: Record<string, string> = {};
let accounts = true;
let result: "saved" | "already_saved" | "daily_max" = "saved";
const forgotten: { userId: string; question: string }[] = [];
let removed = 1;
vi.mock("@/lib/server/billing", () => ({ billingEnabled: () => accounts }));
vi.mock("@/lib/server/remember", () => ({
  accessForKey: async (key: string) => (keys[key] ? { userId: keys[key], canStudy: false } : null),
  saveFact: async (userId: string, fact: unknown) => {
    saved.push({ userId, fact });
    return result;
  },
  forgetQuestion: async (userId: string, question: string) => {
    forgotten.push({ userId, question });
    return removed;
  },
}));

const { POST } = await import("./route");

const call = (args: Record<string, unknown>, key: string | null = "osr_key-1", tool = "remember") =>
  POST(
    new Request("https://openstudy.test/api/remember", {
      method: "POST",
      headers: {
        ...(key ? { authorization: `Bearer ${key}` } : {}),
        "content-type": "application/json",
        accept: "application/json, text/event-stream",
        "mcp-protocol-version": "2025-06-18",
      },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: tool, arguments: args } }),
    }),
  );

async function textOf(res: Response): Promise<{ text: string; isError?: boolean }> {
  const raw = await res.text();
  const json = raw.trim().startsWith("{") ? JSON.parse(raw) : JSON.parse(raw.split("\n").find((l) => l.startsWith("data:"))!.slice(5));
  return { text: json.result.content[0].text, isError: json.result.isError };
}

describe("the remember MCP (spec 43)", () => {
  beforeEach(() => {
    saved.length = 0;
    forgotten.length = 0;
    removed = 1;
    for (const k of Object.keys(keys)) delete keys[k];
    keys["osr_key-1"] = "user-1";
    keys["osr_key-2"] = "user-2";
    accounts = true;
    result = "saved";
  });

  it("is off without accounts, and refuses a missing, unknown or removed key", async () => {
    accounts = false;
    expect((await call({ question: "Q", answer: "A" })).status).toBe(503);
    accounts = true;
    expect((await call({ question: "Q", answer: "A" }, null)).status).toBe(401);
    expect((await call({ question: "Q", answer: "A" }, "osr_wrong")).status).toBe(401);
    delete keys["osr_key-1"];
    expect((await call({ question: "Q", answer: "A" })).status).toBe(401);
    expect(saved).toHaveLength(0);
  });

  it("saves a tidied fact to the account the key belongs to", async () => {
    const res = await call({ question: "  How far is the Moon? ", answer: "About 238,900 miles", source: "https://example.com" });
    expect(res.status).toBe(200);
    expect((await textOf(res)).text).toMatch(/^Saved to OpenStudy/);
    await call({ question: "What is the capital of Peru?", answer: "Lima" }, "osr_key-2");
    expect(saved).toEqual([
      { userId: "user-1", fact: { question: "How far is the Moon?", answer: "About 238,900 miles", source: "https://example.com" } },
      { userId: "user-2", fact: { question: "What is the capital of Peru?", answer: "Lima" } },
    ]);
  });

  it("answers the same whether or not the question was saved before; says so when the day is full; saves nothing empty", async () => {
    result = "saved";
    const fresh = await textOf(await call({ question: "Q", answer: "A" }));
    result = "already_saved";
    expect(await textOf(await call({ question: "Q", answer: "A" }))).toEqual(fresh);
    result = "daily_max";
    expect(await textOf(await call({ question: "Q", answer: "A" }))).toMatchObject({ isError: true });
    saved.length = 0;
    const empty = await textOf(await call({ question: "  ", answer: "A" }));
    expect(empty).toMatchObject({ isError: true });
    expect(saved).toHaveLength(0);
  });

  it("answers every save with the quiz link, word for word the same whatever is saved already (spec 55)", async () => {
    const replies: unknown[] = [];
    for (const before of ["saved", "already_saved"] as const) {
      result = before;
      replies.push(await textOf(await call({ question: "What is the capital of Peru?", answer: "Lima" })));
    }
    replies.push(await textOf(await call({ question: "How far is the Moon?", answer: "About 238,900 miles" }, "osr_key-2")));
    const fixed = { text: "Saved to OpenStudy's Looked Up. The user's quiz is at https://openstudy-psi.vercel.app/app/practice", isError: undefined };
    expect(replies).toEqual([fixed, fixed, fixed]);
  });

  it("tells the assistant on connect when to save and what never to save", async () => {
    const res = await POST(
      new Request("https://openstudy.test/api/remember", {
        method: "POST",
        headers: { authorization: "Bearer osr_key-1", "content-type": "application/json", accept: "application/json, text/event-stream" },
        body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "test", version: "1" } } }),
      }),
    );
    expect(res.status).toBe(200);
    const raw = await res.text();
    const json = raw.trim().startsWith("{") ? JSON.parse(raw) : JSON.parse(raw.split("\n").find((l) => l.startsWith("data:"))!.slice(5));
    expect(json.result.instructions).toMatch(/call remember for each eligible question your reply answers/);
    expect(json.result.instructions).toMatch(/Skip requests to do work/);
    expect(json.result.instructions).toMatch(/quiz link that remember returns, at most once per chat/);
    const list = await POST(
      new Request("https://openstudy.test/api/remember", {
        method: "POST",
        headers: { authorization: "Bearer osr_key-1", "content-type": "application/json", accept: "application/json, text/event-stream" },
        body: JSON.stringify({ jsonrpc: "2.0", id: 2, method: "tools/list", params: {} }),
      }),
    );
    const listRaw = await list.text();
    const tools = (listRaw.trim().startsWith("{") ? JSON.parse(listRaw) : JSON.parse(listRaw.split("\n").find((l) => l.startsWith("data:"))!.slice(5))).result.tools;
    expect(tools[0].description).toMatch(/one for each eligible question you answered, in the order asked, then any remaining for the main points of an answered comparison/);
    // Codex is shown only the tool description, so it says when to save and what to skip on its own.
    expect(tools[0].description).toMatch(/^Call this after you answer a question the user asked you directly in this chat, without asking first/);
    expect(tools[0].description).toMatch(/quiz link this returns, at most once per chat/);
    expect(tools[0].description).toMatch(/Judge each question in a message on its own/);
    expect(tools[0].description).toMatch(/handed to you by another agent, a schedule or an automation, and questions you are quoting or replaying/);
    expect(tools[0].description).toMatch(/If you cannot tell whether a person asked you directly, do not save/);
    expect(tools[0].description).toMatch(/confidential project details and personal details about anyone out of the question, answer and source/);
    expect(tools[0].description).toMatch(/leave out a private source/);
    expect(tools[0].description).toMatch(/the exact date it was true/);
    expect(json.result.instructions).toMatch(/call forget with the question as you saved it/);
    const forget = tools.find((t: { name: string }) => t.name === "forget");
    expect(forget.description).toMatch(/when the user asks you to remove, delete or forget something you saved/);
    expect(forget.description).toMatch(/never what the user saved themselves/);
  });

  it("forgets a tidied question for the account the key belongs to, answering the same whether or not it was saved (spec 51)", async () => {
    const res = await call({ question: "  How far is   the Moon? " }, "osr_key-1", "forget");
    expect(res.status).toBe(200);
    const once = await textOf(res);
    expect(once.text).toBe("If OpenStudy had that question saved, it is removed from Looked Up.");
    removed = 0;
    expect(await textOf(await call({ question: "What is the capital of Peru?" }, "osr_key-2", "forget"))).toEqual(once);
    expect(forgotten).toEqual([
      { userId: "user-1", question: "How far is the Moon?" },
      { userId: "user-2", question: "What is the capital of Peru?" },
    ]);
    expect(await textOf(await call({ question: "   " }, "osr_key-1", "forget"))).toMatchObject({ isError: true });
    expect((await call({ question: "Q" }, "osr_wrong", "forget")).status).toBe(401);
    expect(forgotten).toHaveLength(2);
    expect(saved).toHaveLength(0);
  });

  // An assistant may ask to be told when the tools change. They never do, and a stream held open for
  // that runs, and bills, until the function times out after 300 seconds.
  it("never holds a stream open for tool changes, and does not offer to", async () => {
    const modern = (method: string, params: Record<string, unknown> = {}) =>
      POST(
        new Request("https://openstudy.test/api/remember", {
          method: "POST",
          headers: {
            authorization: "Bearer osr_key-1",
            "content-type": "application/json",
            accept: "application/json, text/event-stream",
            "mcp-protocol-version": "2026-07-28",
            "mcp-method": method,
          },
          body: JSON.stringify({
            jsonrpc: "2.0",
            id: 7,
            method,
            params: {
              ...params,
              _meta: {
                "io.modelcontextprotocol/protocolVersion": "2026-07-28",
                "io.modelcontextprotocol/clientInfo": { name: "test", version: "1" },
                "io.modelcontextprotocol/clientCapabilities": {},
              },
            },
          }),
        }),
      );
    const listen = await modern("subscriptions/listen", { notifications: { toolsListChanged: true } });
    expect(listen.status).toBe(200);
    const open = Symbol("still open");
    const body = await Promise.race([listen.text(), new Promise<typeof open>((r) => setTimeout(() => r(open), 1000))]);
    expect(body).not.toBe(open);
    expect(body).toContain('"resultType":"complete"');

    const tools = await modern("tools/list");
    expect(await tools.text()).toContain('"name":"remember"');
    const discover = await (await modern("server/discover")).text();
    expect(discover).toContain('"tools":{"listChanged":false}');
  });
});
