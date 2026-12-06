import { afterEach, describe, expect, it, vi } from "vitest";

vi.mock("./auth", () => ({ accessToken: async () => "token" }));

import { suggestGroups } from "./ai";

afterEach(() => vi.unstubAllGlobals());

describe("Smart Sort with sets named by folders (spec 47)", () => {
  it("keeps folder and album sets as they are and sends only the other pages to the model", async () => {
    const sent: string[][] = [];
    vi.stubGlobal("fetch", async (url: string, init?: { body?: string }) => {
      if (url === "/api/health") return Response.json({ ai: true, account: true });
      const ids = (JSON.parse(init!.body!) as { pages: { id: string }[] }).pages.map((p) => p.id);
      sent.push(ids);
      return Response.json({ groups: [{ title: "Biology", pageIds: ids }] });
    });
    const page = (id: string, extra: object) => ({ id, kind: "photo" as const, text: "Cells divide by mitosis.", createdAt: "2026-12-05T10:00:00Z", ...extra });
    const { groups, smart } = await suggestGroups([
      page("f1", { suggestedTitle: "Biology Lab", setFrom: "folder" }),
      page("f2", { suggestedTitle: "Biology Lab", setFrom: "folder" }),
      page("a1", { suggestedTitle: "Biology-Lab", setFrom: "album" }),
      page("x1", {}),
    ]);
    expect(smart).toBe(true);
    expect(sent).toEqual([["x1"]]);
    const sets = groups.map((g) => [g.title, [...g.pageIds].sort()]);
    expect(sets).toEqual(expect.arrayContaining([["Biology Lab", ["f1", "f2"]], ["Biology-Lab", ["a1"]], ["Biology", ["x1"]]]));
    expect(new Set(groups.map((g) => g.key)).size).toBe(groups.length);
  });
});
