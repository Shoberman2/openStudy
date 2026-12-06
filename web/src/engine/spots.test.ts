import { describe, expect, it } from "vitest";
import { bySpot, spotOf } from "./spots";

describe("spots on Home (spec 50)", () => {
  it("puts each set in its own spot, in a fixed order, keeping empty spots", () => {
    const sets = [
      { id: "a", type: "class" as const },
      { id: "b" },
      { id: "lookedup", type: "other" as const },
      { id: "c", type: "book" as const },
    ];
    const spots = bySpot(sets);
    expect(spots.map((s) => s.title)).toEqual(["Books", "Classes and courses", "Other"]);
    expect(spots.map((s) => s.projects.map((p) => p.id))).toEqual([["b", "c"], ["a"], ["lookedup"]]);
    expect(bySpot([{ id: "x", type: "class" as const }]).map((s) => s.projects.length)).toEqual([0, 1, 0]);
  });
  it("reads a set without a type as a book, and a type it does not know as other", () => {
    expect(spotOf({})).toBe("book");
    expect(spotOf({ type: "course" as never })).toBe("other");
  });
});
