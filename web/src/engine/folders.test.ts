import { describe, expect, it } from "vitest";
import { groupPages, type GroupPage } from "./grouping";
import { matchingProject } from "./identity";
import { triageGroups } from "./triage";
import { byPath, folderSetName, inFolder, isHiddenPath, titleInFolder } from "./folders";

describe("whole folders (spec 47)", () => {
  it("names each file's set after the folder directly inside the chosen one", () => {
    expect(folderSetName("Atomic Habits/IMG_0001.PNG")).toBe("Atomic Habits");
    expect(folderSetName("Books/Atomic Habits/IMG_0001.PNG")).toBe("Atomic Habits");
    expect(folderSetName("Books/Atomic Habits/Chapter 2/IMG_0040.PNG")).toBe("Atomic Habits");
    expect(folderSetName("Books/  Deep   Work /p1.png")).toBe("Deep Work");
    expect(folderSetName("loose.pdf")).toBeUndefined();
    expect(folderSetName("")).toBeUndefined();
  });

  it("never reads hidden files or folders", () => {
    expect(isHiddenPath("Books/.DS_Store")).toBe(true);
    expect(isHiddenPath("Books/.git/HEAD")).toBe(true);
    expect(isHiddenPath("Books/Atomic Habits/p1.png")).toBe(false);
  });

  it("orders files the way a folder lists them", () => {
    const paths = ["B/Page 10.png", "B/Page 2.png", "B/page 1.png", "A/x.png"];
    expect(byPath(paths, (p) => p)).toEqual(["A/x.png", "B/page 1.png", "B/Page 2.png", "B/Page 10.png"]);
  });

  it("gives pages the folder's name, except a book's own excerpts and highlights", () => {
    expect(titleInFolder({}, "Atomic Habits")).toBe("Atomic Habits");
    expect(titleInFolder({ suggestedTitle: "Week 1" }, "Biology")).toBe("Biology");
    expect(titleInFolder({ verbatim: true, suggestedTitle: "Meditations" }, "Reading")).toBe("Meditations");
    expect(titleInFolder({ sourceBook: "deep work|newport", suggestedTitle: "Deep Work" }, "Reading")).toBe("Deep Work");
    expect(titleInFolder({ suggestedTitle: "Week 1" }, undefined)).toBe("Week 1");
  });

  it("makes one set per folder on Sort, whatever the pages say", () => {
    const page = (id: string, folder: string, text: string, extra: Partial<GroupPage> = {}) => ({ id, kind: "photo" as const, text, createdAt: "2026-12-05T10:00:00Z", ...inFolder({}, folder), ...extra });
    const groups = groupPages([
      page("a1", "Atomic Habits", "Habits are the compound interest of self-improvement."),
      page("a2", "Atomic Habits", "You do not rise to the level of your goals."),
      page("d1", "Deep Work", "Deep work is professional activity in a state of distraction-free concentration."),
      page("d2", "Deep Work", "Shallow work is noncognitively demanding logistical work.", { kind: "screenshot", header: "Chapter One" }),
    ]);
    const sets = groups.map((g) => [g.title, [...g.pageIds].sort()]);
    expect(sets).toEqual(expect.arrayContaining([["Atomic Habits", ["a1", "a2"]], ["Deep Work", ["d1", "d2"]]]));
    expect(groups.length).toBe(2);
  });

  it("marks pages named by their folder, and leaves a book's own pages unmarked", () => {
    expect(inFolder({}, "Biology")).toEqual({ suggestedTitle: "Biology", setFrom: "folder" });
    expect(inFolder({ verbatim: true, suggestedTitle: "Meditations" }, "Reading")).toEqual({ suggestedTitle: "Meditations" });
    expect(inFolder({ suggestedTitle: "Week 1" }, undefined)).toEqual({ suggestedTitle: "Week 1" });
  });

  it("keeps folders with similar names apart, while a folder still joins the same book's excerpts", () => {
    const page = (id: string, extra: Partial<GroupPage>) => ({ id, kind: "photo" as const, text: "Cells divide by mitosis and meiosis in living things.", createdAt: "2026-12-05T10:00:00Z", ...extra });
    const groups = groupPages([
      page("b1", { suggestedTitle: "Biology", setFrom: "folder" }),
      page("b2", { suggestedTitle: "Biology Lab", setFrom: "folder" }),
      page("b3", { suggestedTitle: "Biology", setFrom: "album" }),
      page("s1", { suggestedTitle: "Sapiens", setFrom: "folder" }),
      page("s2", { kind: "note", suggestedTitle: "Sapiens: A Brief History of Humankind", verbatim: true }),
    ]);
    const sets = groups.map((g) => [g.title, [...g.pageIds].sort()]);
    expect(sets).toEqual(expect.arrayContaining([["Biology", ["b1", "b3"]], ["Biology Lab", ["b2"]]]));
    expect(sets.find(([, ids]) => ids.includes("s1"))?.[1]).toEqual(["s1", "s2"]);
    expect(groups.length).toBe(3);
  });

  it("groups folder names the way Sort groups every title, so a page moved on Sort stays in its set after reload", () => {
    const page = (id: string, extra: Partial<GroupPage>) => ({ id, kind: "photo" as const, text: "Cells divide by mitosis.", createdAt: "2026-12-05T10:00:00Z", ...extra });
    const groups = groupPages([
      page("a", { suggestedTitle: "Biology-Lab", setFrom: "folder" }),
      page("b", { suggestedTitle: "Biology Lab", setFrom: "folder" }),
      page("c", { suggestedTitle: "biology  lab", setFrom: "album" }),
      // Moved into "Biology-Lab" on Sort: its title is saved, without a folder mark.
      page("m", { suggestedTitle: "Biology-Lab" }),
      page("d", { suggestedTitle: "Biology", setFrom: "folder" }),
    ]);
    expect(groups.map((g) => [...g.pageIds].sort()).sort()).toEqual([["a", "b", "c", "m"], ["d"]]);
  });

  it("triages a folder's set by exact name: one study set of its name is a sure match, whoever its author", () => {
    const pages = new Map<string, GroupPage>([["b2", { id: "b2", kind: "photo", text: "Lab safety first.", createdAt: "2026-12-05T10:00:00Z", suggestedTitle: "Biology Lab", setFrom: "folder" }]]);
    const group = [{ key: "t:biology lab", title: "Biology Lab", pageIds: ["b2"] }];
    expect(triageGroups(group, pages, [{ title: "Biology" }, { title: "Biology Lab", author: "Someone" }]).get("t:biology lab")).toEqual({ strength: "strong" });
    expect(triageGroups(group, pages, [{ title: "Biology" }, { title: "Biology Labs" }]).get("t:biology lab")).toEqual({ strength: "strong" });
  });

  it("files a folder's set into a study set only of exactly its name; other sets still match the same book", () => {
    const projects = [{ title: "Biology" }, { title: "Sapiens: A Brief History of Humankind" }];
    expect(matchingProject(projects, "Biology Lab", undefined, true)).toBeUndefined();
    expect(matchingProject(projects, "biology", undefined, true)?.title).toBe("Biology");
    expect(matchingProject([{ title: "Biology", author: "Campbell" }], "Biology", "Raven", true)?.title).toBe("Biology");
    expect(matchingProject(projects, "Sapiens", undefined, true)).toBeUndefined();
    expect(matchingProject(projects, "Sapiens")?.title).toBe("Sapiens: A Brief History of Humankind");
  });
});
