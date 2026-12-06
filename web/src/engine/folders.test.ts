import { describe, expect, it } from "vitest";
import { groupPages, type GroupPage } from "./grouping";
import { byPath, folderSetName, isHiddenPath, titleInFolder } from "./folders";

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
    const page = (id: string, folder: string, text: string, extra: Partial<GroupPage> = {}) => ({ id, kind: "photo" as const, text, createdAt: "2026-12-05T10:00:00Z", suggestedTitle: titleInFolder({}, folder), ...extra });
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
});
