import { afterEach, describe, expect, it, vi } from "vitest";

vi.mock("./auth", () => ({ accessToken: async () => "token" }));

import { suggestGroups } from "./ai";
import { groupPages } from "@/engine/grouping";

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
    expect(sets).toEqual(expect.arrayContaining([["Biology Lab", ["a1", "f1", "f2"]], ["Biology", ["x1"]]]));
    expect(groups.length).toBe(2);
    expect(new Set(groups.map((g) => g.key)).size).toBe(groups.length);
  });

  it("groups every page offline together when the model fails, with no two sets sharing a key", async () => {
    vi.stubGlobal("fetch", async (url: string) => {
      if (url === "/api/health") return Response.json({ ai: true, account: true });
      return new Response("busy", { status: 503 });
    });
    const page = (id: string, extra: object) => ({ id, kind: "photo" as const, text: "Cells divide by mitosis.", createdAt: "2026-12-05T10:00:00Z", ...extra });
    const all = [
      page("f1", { suggestedTitle: "Biology", setFrom: "folder" }),
      page("f2", { suggestedTitle: "Biology:2", setFrom: "folder" }),
      page("l1", { suggestedTitle: "Biology" }),
      page("x1", {}),
    ];
    const { groups, smart } = await suggestGroups(all);
    expect(smart).toBe(false);
    expect(groups).toEqual(groupPages(all));
    expect(new Set(groups.map((g) => g.key)).size).toBe(groups.length);
  });
});
