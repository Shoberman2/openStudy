import { describe, expect, it } from "vitest";
import { clippingsToPages, isKindleClippings, parseKindleClippings } from "./clippings";
import { dropDuplicates } from "./dedupe";
import { fileKind, readRMarkdown, readRScript, readTextFile } from "./formats";

const SEP = "==========";
const entry = (head: string, meta: string, body: string) => `${head}\r\n${meta}\r\n\r\n${body}\r\n${SEP}\r\n`;

const FILE =
  "﻿" +
  entry("Atomic Habits (Clear, James)", "- Your Highlight on page 27 | Location 345-48 | Added on Monday, 3 June 2024 08:15:02", "You do not rise to the level of your goals.") +
  entry("Atomic Habits (Clear, James)", "- Your Highlight on page 27 | Location 345-52 | Added on Monday, 3 June 2024 08:15:40", "You do not rise to the level of your goals. You fall to the level of your systems.") +
  entry("Atomic Habits (Clear, James)", "- Your Note on page 27 | Location 350 | Added on Monday, 3 June 2024 08:16:00", "Systems over goals: build the routine first.") +
  entry("Atomic Habits (Clear, James)", "- Your Bookmark on page 30 | Location 400 | Added on Monday, 3 June 2024 08:17:00", "") +
  entry("Thinking, Fast and Slow (Daniel Kahneman)", "- Your Highlight at location 1200-1203 | Added on Tuesday, 4 June 2024 21:00:00", "Nothing in life is as important as you think it is, while you are thinking about it.") +
  entry("Atomic Habits (Clear, James)", "- Your Highlight on page 27 | Location 345-48 | Added on Monday, 3 June 2024 08:15:02", "You do not rise to the level of your goals.");

describe("Kindle My Clippings.txt (spec 25)", () => {
  it("is recognised by its separators and its '- Your ...' lines, and plain notes are not", () => {
    expect(isKindleClippings(FILE)).toBe(true);
    expect(isKindleClippings("Chapter 1\n==========\nSome notes")).toBe(false);
    expect(isKindleClippings("# Heading\n\nJust notes.")).toBe(false);
  });

  it("reads title, author ('Last, First' turned round), kind, page and location, past a BOM and CRLF", () => {
    const c = parseKindleClippings(FILE);
    expect(c).toHaveLength(6);
    expect(c[0]).toEqual({ title: "Atomic Habits", author: "James Clear", type: "highlight", page: 27, location: [345, 348], text: "You do not rise to the level of your goals." });
    expect(c[2]).toMatchObject({ type: "note", location: [350, 350] });
    expect(c[3]).toMatchObject({ type: "bookmark", text: "" });
    expect(c[4]).toMatchObject({ title: "Thinking, Fast and Slow", author: "Daniel Kahneman", page: undefined, location: [1200, 1203] });
  });

  it("keeps the longest version of an extended highlight, drops bookmarks and repeats, and puts a note after its highlight", () => {
    const pages = clippingsToPages(parseKindleClippings(FILE));
    expect(pages.map((p) => p.text)).toEqual([
      "You do not rise to the level of your goals. You fall to the level of your systems.",
      "Systems over goals: build the routine first.",
      "Nothing in life is as important as you think it is, while you are thinking about it.",
    ]);
    expect(pages[0]).toMatchObject({ kind: "note", suggestedTitle: "Atomic Habits", suggestedAuthor: "James Clear", verbatim: true, pageNumber: 27, sourceIndex: 1 });
    // A note is the reader's own words, not a quote to learn word for word.
    expect(pages[1].verbatim).toBeUndefined();
    expect(pages[2]).toMatchObject({ suggestedTitle: "Thinking, Fast and Slow", suggestedAuthor: "Daniel Kahneman" });
  });

  it("is read as clippings whatever the file is called", () => {
    const r = readTextFile("My Clippings.txt", FILE);
    expect(r.pages).toHaveLength(3);
    expect(readTextFile("kindle.txt", FILE).pages).toHaveLength(3);
  });

  it("importing the file again adds only the new highlights, short ones too", () => {
    const first = clippingsToPages(parseKindleClippings(entry("Dune (Frank Herbert)", "- Your Highlight on page 8 | Location 90-90 | Added on Monday, 3 June 2024", "Fear is the mind-killer.")));
    const grown = clippingsToPages(
      parseKindleClippings(
        entry("Dune (Frank Herbert)", "- Your Highlight on page 8 | Location 90-90 | Added on Monday, 3 June 2024", "Fear is the mind-killer.") +
          entry("Dune (Frank Herbert)", "- Your Highlight on page 9 | Location 95-95 | Added on Monday, 3 June 2024", "I will face my fear."),
      ),
    );
    const { fresh, duplicates } = dropDuplicates(first, grown);
    expect(fresh.map((p) => p.text)).toEqual(["I will face my fear."]);
    expect(duplicates).toBe(1);
    // A short note again is a duplicate too; the same short line from another book is not, nor is a
    // short line with no book.
    const note = clippingsToPages(parseKindleClippings(entry("Dune (Frank Herbert)", "- Your Note on page 8 | Location 90 | Added on Monday, 3 June 2024", "Litany!")));
    expect(dropDuplicates([...first, ...note], note).fresh).toEqual([]);
    expect(dropDuplicates(first, [{ ...first[0], suggestedTitle: "Children of Dune" }]).fresh).toHaveLength(1);
    expect(dropDuplicates([{ text: "Fear is the mind-killer." }], [{ text: "Fear is the mind-killer." }]).fresh).toHaveLength(1);
  });

  it("reads a German Kindle's words for note and bookmark", () => {
    const de =
      entry("Die Verwandlung (Kafka, Franz)", "- Ihre Markierung auf Seite 5 | Position 70-72 | Hinzugefügt am Montag, 3. Juni 2024 08:15:02", "Als Gregor Samsa eines Morgens aus unruhigen Träumen erwachte.") +
      entry("Die Verwandlung (Kafka, Franz)", "- Ihre Notiz auf Seite 5 | Position 72 | Hinzugefügt am Montag, 3. Juni 2024 08:16:00", "Der berühmte erste Satz.") +
      entry("Die Verwandlung (Kafka, Franz)", "- Ihr Lesezeichen auf Seite 9 | Position 120 | Hinzugefügt am Montag, 3. Juni 2024 08:17:00", "");
    const c = parseKindleClippings(de);
    expect(c.map((x) => x.type)).toEqual(["highlight", "note", "bookmark"]);
    expect(c[0]).toMatchObject({ author: "Franz Kafka", page: 5, location: [70, 72] });
    expect(clippingsToPages(c)).toHaveLength(2);
  });
});

describe("R scripts and R Markdown (spec 25)", () => {
  it("are read as text files", () => {
    for (const n of ["analysis.R", "analysis.r", "report.Rmd", "slides.qmd"]) expect(fileKind(n, "")).toBe("text");
  });

  it("an R script: comments are text, RStudio section lines are headings, code stays code", () => {
    const script = [
      "# Load the data ----",
      "# Read the survey file and keep complete rows.",
      "df <- read.csv('survey.csv')",
      "df <- na.omit(df)",
      "",
      "## Model ====",
      "#' A linear model of income on age.",
      "fit <- lm(income ~ age, data = df)  # simple fit",
      "summary(fit)",
      "##########",
    ].join("\r\n");
    const r = readRScript(script);
    expect(r.pages.map((p) => p.heading)).toEqual(["Load the data", "Model"]);
    expect(r.pages[0].text).toContain("Read the survey file and keep complete rows.");
    expect(r.pages[0].text).toContain("df <- read.csv('survey.csv')");
    expect(r.pages[1].text).toContain("A linear model of income on age.");
    expect(r.pages[1].text).toContain("fit <- lm(income ~ age, data = df)  # simple fit");
    expect(r.pages.map((p) => p.text).join("\n")).not.toContain("####");
    // Through readTextFile by name: a "#" comment is not a Markdown heading.
    expect(readTextFile("model.R", script).pages.map((p) => p.heading)).toEqual(["Load the data", "Model"]);
  });

  it("R Markdown: front matter gives the title, headings stay headings, and a '#' inside a chunk is a comment", () => {
    const rmd = [
      "---",
      'title: "Week 3: Regression"',
      "output: html_document",
      "---",
      "",
      "# Simple regression {#simple}",
      "",
      "A regression line minimises the squared residuals.",
      "",
      "```{r}",
      "# fit the model",
      "fit <- lm(y ~ x)",
      "```",
      "",
      "## Checking the fit",
      "",
      "- Plot the residuals against the fitted values.",
    ].join("\n");
    const r = readRMarkdown(rmd);
    expect(r.sourceTitle).toBe("Week 3: Regression");
    expect(r.pages.map((p) => p.heading)).toEqual(["Simple regression", "Checking the fit"]);
    expect(r.pages[0].text).toContain("fit the model");
    expect(r.pages[0].text).toContain("fit <- lm(y ~ x)");
    expect(r.pages[0].text).not.toContain("output: html_document");
    expect(r.pages[1].text).toContain("Plot the residuals against the fitted values.");
    expect(readTextFile("week3.qmd", rmd).sourceTitle).toBe("Week 3: Regression");
  });
});
