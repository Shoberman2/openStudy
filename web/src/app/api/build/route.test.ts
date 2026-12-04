import { beforeEach, describe, expect, it, vi } from "vitest";

// The build route with its model calls and AI limits replaced, to see when the action ends (spec 30).
const order: string[] = [];
const end = vi.fn(async () => void order.push("end"));
let calls = 0;

vi.mock("@/lib/server/ai-guard", () => ({
  beginAi: async () => ({ meter: { add() {}, lost() {}, cents: () => 0, complete: () => true }, end }),
}));
vi.mock("@/lib/server/claude", () => ({
  aiEnabled: () => true,
  noAi: () => Response.json({ error: "no_ai" }, { status: 503 }),
  aiFailed: () => Response.json({ error: "ai_error" }, { status: 502 }),
  callWorstCents: () => 1,
  structuredCall: async () => {
    const n = ++calls;
    if (n === 1) {
      order.push("chunk 1 failed");
      throw new Error("refused");
    }
    await new Promise((r) => setTimeout(r, 20));
    order.push(`chunk ${n} done`);
    return { lessons: [], quotes: [] };
  },
}));

const { POST } = await import("./route");

describe("POST /api/build (spec 30)", () => {
  beforeEach(() => {
    order.length = 0;
    calls = 0;
    end.mockClear();
  });

  it("ends the action only after every chunk finished, even when one failed first", async () => {
    const pages = Array.from({ length: 130 }, (_, i) => ({ id: `p${i}`, text: `Page ${i}` }));
    const req = new Request("http://localhost/api/build", { method: "POST", body: JSON.stringify({ project: { title: "Biology" }, pages, wantQuotes: false }) });
    const res = await POST(req);
    expect(res.status).toBe(502);
    expect(order).toEqual(["chunk 1 failed", "chunk 2 done", "chunk 3 done", "end"]);
    expect(end).toHaveBeenCalledTimes(1);
  });
});
