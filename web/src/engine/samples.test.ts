import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { addSample, emptyLibrary, normalizeLibrary, type RawLibrary } from "./library";

const read = (path: string) => readFileSync(resolve(__dirname, "../../..", path), "utf8");
const text = read("shared/sample-library.json");
const sample = JSON.parse(text) as Required<Pick<RawLibrary, "projects" | "pages" | "lessons" | "cards">>;
const now = new Date("2026-12-27T12:00:00Z");

describe("The samples quote only books that are free to use", () => {
  it("names an edition and a place for every page of a sample book", () => {
    const sources = read("shared/SAMPLE-SOURCES.md");
    for (const book of sample.projects.filter((p) => p.type === "book")) {
      const year = sources.match(new RegExp(`\\*\\*${book.title}\\*\\* by ${book.author}.*first published in \\w+ in (\\d{4})`))?.[1];
      expect(Number(year), book.title).toBeLessThan(1900);
      for (const p of sample.pages.filter((x) => x.projectId === book.id)) expect(sources).toContain(`| ${p.id} | ${book.title} |`);
    }
  });

  it("quotes a page word for word", () => {
    const quotes = sample.cards.filter((c) => c.kind === "quote");
    expect(quotes).toHaveLength(10);
    for (const q of quotes) expect(sample.pages.find((p) => p.id === q.pageId)?.text).toContain(q.statement);
  });

  it("has no line of the borrowed books in the apps or on the home page, and the same samples on the iPhone", () => {
    const shown = ["web/src/components/landing/Visuals.tsx", "web/src/components/landing/Demos.tsx", "web/src/app/page.tsx"].map(read).join("\n");
    for (const line of ["Carnegie\\b", "Win Friends", "Criticism is futile", "sweetest", "stands in the way", "power over your mind", "Waste no more time"])
      expect(text + shown).not.toMatch(new RegExp(line));
    expect(read("ios/OpenStudy/Resources/sample-library.json")).toBe(text);
  });
});

describe("A library that has the earlier sample books", () => {
  const earlier = normalizeLibrary(
    {
      projects: [{ ...sample.projects[0], title: "The earlier book", author: "Somebody" }],
      pages: [{ ...sample.pages[0], text: "An earlier page." }],
      lessons: [{ ...sample.lessons[0], title: "An earlier lesson", level: 3, sessions: 3 }],
      cards: [{ ...sample.cards[0], statement: "An earlier card." }],
    },
    now,
  );

  it("keeps them as they are when the new ones are added", () => {
    const lib = addSample(earlier, sample, now);
    for (const part of ["projects", "pages", "lessons", "cards"] as const) expect(lib[part][0]).toEqual(earlier[part][0]);
    expect(lib.projects.map((p) => p.title)).toEqual(["The earlier book", "Walden", "Meditations", "BIO 101: Cell Biology"]);
    expect(addSample(lib, sample, now).cards).toHaveLength(lib.cards.length);
  });

  it("gives every new card its own lesson and page", () => {
    const lib = addSample(emptyLibrary(), sample, now);
    expect(lib.cards).toHaveLength(sample.cards.length);
    for (const c of lib.cards) {
      expect(lib.lessons.find((l) => l.id === c.lessonId)?.projectId).toBe(c.projectId);
      expect(lib.pages.find((p) => p.id === c.pageId)?.projectId).toBe(c.projectId);
    }
  });
});

describe("What Apple reads and a person can open", () => {
  it("declares the data the iPhone app collects, none of it for tracking, and why it reads a file's date", () => {
    const file = read("ios/OpenStudy/Resources/PrivacyInfo.xcprivacy");
    const types = [...file.matchAll(/<key>NSPrivacyCollectedDataType<\/key>\s*<string>NSPrivacyCollectedDataType(\w+)<\/string>/g)].map((m) => m[1]);
    expect(types).toEqual(["EmailAddress", "Name", "OtherUserContent", "UserID", "DeviceID", "ProductInteraction"]);
    expect(file.match(/<key>NSPrivacyCollectedDataTypeTracking<\/key>\s*<false\/>/g)).toHaveLength(types.length);
    expect(file).toMatch(/NSPrivacyAccessedAPICategoryFileTimestamp<\/string>\s*<key>NSPrivacyAccessedAPITypeReasons<\/key>\s*<array>\s*<string>C617\.1</);
  });

  it("links the privacy page from the iPhone profile", () => {
    expect(read("ios/OpenStudy/Views/ProfileView.swift")).toMatch(/Link\("Privacy policy", destination: privacy\)/);
  });

  it("says on the iPhone how to make the notes file on a Mac, with the exporter that is there", () => {
    const sheet = read("ios/OpenStudy/Views/ImportViews.swift").split("struct AppleNotesSheet")[1].split("struct PasteNotesSheet")[0];
    expect(sheet).toContain('Text("How to export on a Mac")');
    const exporter = sheet.match(/:\\nnode (\S+\.mjs)"/)?.[1] ?? "no exporter named";
    expect(read(exporter)).toContain('"apple-notes.json"');
    expect(sheet).toMatch(/apple-notes\.json, in iCloud Drive/);
  });
});
