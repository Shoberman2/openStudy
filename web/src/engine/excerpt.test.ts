import { describe, expect, it } from "vitest";
import { emptyLibrary } from "./library";
import { parseNotes } from "./notes";
import { excerptFromHash, excerptPages, saveExcerpts } from "./excerpt";

// Formats copied from Apple Books, as verified in public copies (Roger-Wu/remove-apple-books-citation, 2022;
// TidBITS Talk "Copying from Apple Books", October 2025).
const WITH_LINK = `“Eliminate all other factors, and the one which remains must be the truth.”

Excerpt From
The Sign of the Four
Arthur Conan Doyle
https://books.apple.com/tw/book/the-sign-of-the-four/id395537209?l=en
This material may be protected by copyright.`;
const NO_LINK = `“Binary search only works when the list is sorted.”

Excerpt From
Grokking Algorithms
Aditya Bhargava
This material may be protected by copyright.`;
const NO_AUTHOR = `“A personal PDF has no store link.”

Excerpt From
Lecture 4 Notes
This material may be protected by copyright.`;
const TITLE_AND_LINK = `“Only a title and a link.”

Excerpt From
Some Title
https://books.apple.com/us/book/id1
This material may be protected by copyright.`;

describe("Apple Books excerpts (spec 20)", () => {
  it.each([
    [WITH_LINK, "The Sign of the Four", "Arthur Conan Doyle", "Eliminate all other factors, and the one which remains must be the truth."],
    [NO_LINK, "Grokking Algorithms", "Aditya Bhargava", "Binary search only works when the list is sorted."],
    [NO_AUTHOR, "Lecture 4 Notes", undefined, "A personal PDF has no store link."],
    [TITLE_AND_LINK, "Some Title", undefined, "Only a title and a link."],
  ])("reads the footer: %#", (text, title, author, body) => {
    expect(parseNotes(text)).toEqual([{ text: body, suggestedTitle: title, suggestedAuthor: author, verbatim: true }]);
  });

  it("splits several excerpts copied from Show Highlights & Notes", () => {
    const pages = excerptPages(`${WITH_LINK}\n\n${NO_LINK}`, new Date(2026, 10, 29));
    expect(pages.map((p) => p.suggestedTitle)).toEqual(["The Sign of the Four", "Grokking Algorithms"]);
    expect(pages.every((p) => p.verbatim && p.kind === "note" && p.projectId === null)).toBe(true);
  });

  it("keeps text without a footer as one page", () => {
    const pages = excerptPages("“First line of a passage\nthat wraps onto a second line.”");
    expect(pages).toHaveLength(1);
    expect(pages[0].text).toBe("First line of a passage that wraps onto a second line.");
    expect(pages[0].verbatim).toBeUndefined();
    expect(excerptPages("   ")).toEqual([]);
  });

  it("saves into the inbox once, even when the same link opens twice", () => {
    const first = saveExcerpts(emptyLibrary(), WITH_LINK, "link");
    expect(first.added).toHaveLength(1);
    expect(first.lib.events.at(-1)).toMatchObject({ name: "import", props: { kind: "books_excerpt", via: "link", count: 1, duplicates: 0 } });
    const again = saveExcerpts(first.lib, WITH_LINK, "link");
    expect(again.added).toHaveLength(0);
    expect(again.duplicates).toBe(1);
    expect(again.lib.pages).toHaveLength(1);
  });

  it("review round 10: sharing an excerpt again after its group was renamed on Sort is still a duplicate", () => {
    const first = saveExcerpts(emptyLibrary(), WITH_LINK, "link");
    expect(first.added[0].sourceBook).toBe("the sign of the four\u0000arthur conan doyle");
    const id = first.added[0].id;
    const renamed = { ...first.lib, pages: first.lib.pages.map((p) => (p.id === id ? { ...p, suggestedTitle: "Holmes excerpts" } : p)) };
    const again = saveExcerpts(renamed, WITH_LINK, "link");
    expect(again.added).toHaveLength(0);
    expect(again.duplicates).toBe(1);
  });

  it("reads the text from the link fragment without turning + into a space", () => {
    expect(excerptFromHash(`#t=${encodeURIComponent("C++ and 1 + 1")}`)).toBe("C++ and 1 + 1");
    expect(excerptFromHash(`#t=${encodeURIComponent(WITH_LINK)}`)).toBe(WITH_LINK);
    expect(excerptFromHash("#t=")).toBeNull();
    expect(excerptFromHash("")).toBeNull();
    expect(excerptFromHash("#t=%E0%A4%A")).toBeNull();
  });
});
