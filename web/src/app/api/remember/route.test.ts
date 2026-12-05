import { beforeEach, describe, expect, it, vi } from "vitest";

const saved: { userId: string; fact: unknown }[] = [];
const keys: Record<string, string> = {};
let accounts = true;
let result: "saved" | "already_saved" | "daily_max" = "saved";
vi.mock("@/lib/server/billing", () => ({ billingEnabled: () => accounts }));
vi.mock("@/lib/server/remember", () => ({
  userForKey: async (key: string) => keys[key] ?? null,
  saveFact: async (userId: string, fact: unknown) => {
    saved.push({ userId, fact });
    return result;
  },
}));

const { POST } = await import("./route");

const call = (args: Record<string, unknown>, key: string | null = "osr_key-1") =>
  POST(
    new Request("https://openstudy.test/api/remember", {
      method: "POST",
      headers: {
        ...(key ? { authorization: `Bearer ${key}` } : {}),
        "content-type": "application/json",
        accept: "application/json, text/event-stream",
        "mcp-protocol-version": "2025-06-18",
      },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "remember", arguments: args } }),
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
    expect(tools[0].description).toMatch(/Judge each question in a message on its own/);
    expect(tools[0].description).toMatch(/handed to you by another agent, a schedule or an automation, and questions you are quoting or replaying/);
    expect(tools[0].description).toMatch(/If you cannot tell whether a person asked you directly, do not save/);
    expect(tools[0].description).toMatch(/confidential project details and personal details about anyone out of the question, answer and source/);
    expect(tools[0].description).toMatch(/leave out a private source/);
    expect(tools[0].description).toMatch(/the exact date it was true/);
  });
});
