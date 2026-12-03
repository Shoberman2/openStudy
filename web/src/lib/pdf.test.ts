import { expect, it } from "vitest";
import { splitHeading } from "./pdf";

it("only the heading line leaves a PDF page's text, not later lines with the same words (spec 22)", () => {
  const { heading, body } = splitHeading([
    { size: 24, text: "Binary search" },
    { size: 12, text: "Binary search" },
    { size: 12, text: "Each step halves the part of the sorted list still in play." },
  ]);
  expect(heading).toBe("Binary search");
  expect(body).toBe("Binary search\nEach step halves the part of the sorted list still in play.");
});
