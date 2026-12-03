import { describe, expect, it } from "vitest";
import { checkTyped } from "./check";

describe("grading (spec 22)", () => {
  it("a wrong answer of one to three characters is wrong, not a forgiven typo", () => {
    expect(checkTyped("x", "R")).toBe("wrong");
    expect(checkTyped("it", "is")).toBe("wrong");
    expect(checkTyped("RNA", "DNA")).toBe("wrong");
    expect(checkTyped("dna", "DNA")).toBe("correct");
    // From four characters up one typo is still forgiven.
    expect(checkTyped("fase", "face")).toBe("close");
    expect(checkTyped("resentmant", "resentment")).toBe("close");
  });

  it("a unit matches its short form, plural and full name", () => {
    const same: [string, string][] = [
      ["12 inch", "12 inches"],
      ["12 in", "12 inches"],
      ["50 mi", "50 miles"],
      ["10 km", "10 kilometers"],
      ["10 kilometres", "10 km"],
      ["25%", "25 percent"],
      ["25 percent", "25%"],
      ["3 lbs", "3 pounds"],
      ["2 hrs", "2 hours"],
      ["5 boxes", "5 box"],
      ["4 houses", "4 house"],
      ["60 mph", "60 miles per hour"],
    ];
    for (const [typed, answer] of same) expect(checkTyped(typed, answer), `${typed} for ${answer}`).toBe("correct");
  });

  it("a percentage is checked as a number, not as code", () => {
    expect(checkTyped("24.8%", "25%")).toBe("correct");
    expect(checkTyped("26%", "25%")).toBe("close");
    expect(checkTyped("40%", "25%")).toBe("wrong");
    expect(checkTyped("%>%", "%>%")).toBe("correct");
    expect(checkTyped("%<%", "%>%")).toBe("wrong");
  });

  it("a different unit is still wrong", () => {
    const different: [string, string][] = [
      ["238,900 km", "About 238,900 miles"],
      ["50 kg", "50 lb"],
      ["10 m", "10 mi"],
      ["60 kph", "60 mph"],
      ["5 mils", "5 miles"],
    ];
    for (const [typed, answer] of different) expect(checkTyped(typed, answer), `${typed} for ${answer}`).toBe("wrong");
  });
});
