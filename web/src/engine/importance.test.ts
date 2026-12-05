import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import sample from "../data/sample-library.json";
import notes from "../../../shared/fixtures/apple-notes.json";
import { buildOffline } from "./builder";
import { asidePages, definedTerm, pageRole, sentenceWeight, studyPages, withoutPointers } from "./importance";
import { buildProject } from "./classbuilder";
import { nextBite, starterPageIds } from "./triage";
import type { Library } from "./types";

// A made-up book about practice, photographed page by page, with everything around its ideas.
const BOOK = {
  copyright:
    "Copyright © 2024 by Dana Reyes. All rights reserved. Published in the United States by Northfield Books, an imprint of Harbor House. No part of this book may be reproduced in any form without written permission. Library of Congress Cataloging-in-Publication Data is available. ISBN 978-0-00-000000-0. Printed in the United States of America. 10 9 8 7 6 5 4 3 2 1 First Edition",
  contents:
    "Contents Introduction 1 Part One: The Practice Loop 1 Why Repetition Fails 9 2 The Edge of Ability 27 3 Feedback That Teaches 45 Part Two: Making It Stick 4 Spacing and Sleep 63 5 Testing Yourself 81 Conclusion 99 Notes 105 Index 117",
  praise:
    "Praise for The Practice Effect “A riveting tour of how people really get better at things.” —Malcolm Ortiz, bestselling author of Small Wins “Reyes writes with warmth and rigor. A must-read for anyone who teaches.” —The New York Times Book Review “I could not put it down.” —Priya Natarajan, author of The Long Game",
  intro:
    "Deliberate practice is the habit of working at the edge of your ability with a clear goal and fast feedback. In other words, the key idea of this book is that how you practice matters more than how long you practice. I remember the first time I tried to learn the cello, sawing through the same song every evening for a month. My teacher listened and asked, “What are you trying to fix?” Most people practice by repeating what they can already do, which is why their skill stops growing after a few weeks. In the next chapter, we will look at the history of this idea.",
  chapter:
    "There are three parts to effective feedback: it is specific, it is fast, and it points to the next step. Feedback refers to information about the gap between what you did and what you meant to do. When feedback arrives days later, learners cannot connect it to the action that caused the mistake. Have you ever wondered why video games are so easy to learn? One afternoon my nephew showed me how he mastered a new level in under an hour. Spacing practice sessions apart leads to stronger memories because each session forces the brain to retrieve what it learned. As we saw in Chapter 1, repetition alone does not build skill.",
  notes:
    "Notes Introduction 1. K. A. Ericsson, R. T. Krampe and C. Tesch-Römer, “The Role of Deliberate Practice,” Psychological Review 100, no. 3 (1993): 363–406. 2. Ibid., 370. 3. J. Hattie and H. Timperley, “The Power of Feedback,” Review of Educational Research 77 (2007): 81–112. 4. N. Cepeda et al., “Spacing Effects in Learning,” Psychological Science 19 (2008): 1095–1102. 5. See https://doi.org/10.0000/example.",
  index:
    "Index attention, 12, 45–47 cello, 3, 18 deliberate practice, 1–5, 22, 61 edge of ability, 27–33 feedback, 45–60, 88 games, 51 memory, 63–70, 92 repetition, 9–15 sleep, 66–69 spacing, 63–75 testing effect, 81–90",
  thanks:
    "This book would not exist without many people. I am deeply grateful to my editor, Sam Hale, who read every draft. Thanks also to my agent, Lin Park, for believing in the idea early. I want to thank the teachers and students who let me watch them practice. Finally, I am grateful to my family for their patience.",
  about:
    "About the Author Dana Reyes is a cognitive scientist and former music teacher. She lives in Portland with her family and a very patient dog.",
};

describe("What is worth studying in a book (spec 44)", () => {
  it("tells a book's ideas from the pages around them", () => {
    expect(pageRole(BOOK.copyright)).toBe("front");
    expect(pageRole(BOOK.contents)).toBe("contents");
    expect(pageRole(BOOK.praise)).toBe("praise");
    expect(pageRole(BOOK.intro)).toBe("body");
    expect(pageRole(BOOK.chapter)).toBe("body");
    expect(pageRole(BOOK.notes)).toBe("notes");
    expect(pageRole(BOOK.index)).toBe("index");
    expect(pageRole(BOOK.thanks)).toBe("thanks");
    expect(pageRole(BOOK.about)).toBe("about");
    // The running header can name the part too.
    expect(pageRole("Habit, 14, 22–25 Identity, 30–41 Keystone habits, 100–9 Loop, 19–21, 47 Motivation, 3, 66 Reward, 19, 58–60 Routine, 19–21 Willpower, 131–40", "Index")).toBe("index");
  });

  it("never skips a page that is study material", () => {
    for (const p of sample.pages as { text: string; header?: string }[]) expect(pageRole(p.text, p.header), p.text.slice(0, 60)).toBe("body");
    const dir = join(__dirname, "fixtures");
    for (const f of readdirSync(dir)) {
      for (const section of readFileSync(join(dir, f), "utf8").split(/\n(?=# )/)) expect(pageRole(section), `${f}: ${section.slice(0, 40)}`).toBe("body");
    }
    for (const n of (notes as { notes: { body?: string; text?: string }[] }).notes) {
      const text = n.body ?? n.text ?? "";
      if (text.split(/\s+/).length > 20) expect(pageRole(text), text.slice(0, 40)).toBe("body");
    }
    // A history page has many years; a page about gratitude says thank you; neither is skipped.
    const history =
      "The war began in 1861 and ended in 1865. Lincoln was elected in 1860 and again in 1864. The Emancipation Proclamation took effect in 1863. Reconstruction lasted until 1877, when federal troops left the South. The Fourteenth Amendment was ratified in 1868 and the Fifteenth in 1870.";
    expect(pageRole(history)).toBe("body");
    const gratitude =
      "Saying thank you does more than please the other person. People who write down three things they are grateful for each night sleep better. Thanking a coworker makes them more likely to help you again. Gratitude works because it turns attention toward what is going well.";
    expect(pageRole(gratitude)).toBe("body");
  });

  it("drops lines that only point elsewhere and ranks ideas above stories", () => {
    expect(sentenceWeight("In the next chapter, we will look at the history of this idea.")).toBe(0);
    expect(sentenceWeight("See Chapter 4 for the full list of exercises.")).toBe(0);
    expect(sentenceWeight("I am deeply grateful to my editor, Sam Hale, who read every draft.")).toBe(0);
    expect(sentenceWeight("See https://doi.org/10.0000/example for the full data.")).toBe(0);
    expect(sentenceWeight("Saying thank you releases a small amount of dopamine.")).toBe(1);
    const definition = sentenceWeight("Feedback refers to information about the gap between what you did and what you meant to do.");
    const numbered = sentenceWeight("There are three parts to effective feedback: it is specific, it is fast, and it points to the next step.");
    const cause = sentenceWeight("Spacing practice sessions apart leads to stronger memories because each session forces the brain to retrieve what it learned.");
    const story = sentenceWeight("One afternoon my nephew showed me how he mastered a new level in under an hour.");
    const question = sentenceWeight("Have you ever wondered why video games are so easy to learn?");
    const dialogue = sentenceWeight("My teacher listened and asked, “What are you trying to fix?”");
    for (const idea of [definition, numbered, cause]) for (const aside of [story, dialogue]) expect(idea).toBeGreaterThan(aside);
    expect(Math.max(story, dialogue)).toBeLessThan(1);
    expect(question).toBe(0);
    expect(Math.max(definition, numbered, cause)).toBeLessThanOrEqual(2);
  });

  it("studies only the body pages, unless no page is one", () => {
    const pages = Object.entries(BOOK).map(([id, text]) => ({ id, text }));
    expect(studyPages(pages).map((p) => p.id)).toEqual(["intro", "chapter"]);
    const onlyContents = [{ id: "c", text: BOOK.contents }];
    expect(studyPages(onlyContents)).toEqual(onlyContents);
  });

  it("builds cards only from the book's ideas, the main ideas first", () => {
    const pages = Object.entries(BOOK).map(([id, text]) => ({ id, text }));
    const built = buildOffline({ title: "The Practice Effect", author: "Dana Reyes" }, pages);
    const cards = built.lessons.flatMap((l) => l.cards);
    expect(cards.length).toBeGreaterThan(0);
    expect(new Set(cards.map((c) => c.pageId))).toEqual(new Set(["intro", "chapter"]));
    const statements = cards.map((c) => c.statement).join(" ");
    expect(statements).not.toMatch(/next chapter|Chapter 1|grateful|ISBN|bestselling/);
    // The praise page's blurbs are not offered as lines to memorize.
    expect(built.quotes.every((q) => q.pageId === "intro" || q.pageId === "chapter")).toBe(true);
    // The ideas are kept; the question, the story and the dialogue are not, with three ideas or more.
    expect(statements).toMatch(/Deliberate practice is the habit/);
    expect(statements).toMatch(/Feedback refers to/);
    expect(statements).not.toMatch(/Have you ever wondered|One afternoon my nephew|My teacher listened/);
    // A definition blanks the term it defines.
    expect(cards.find((c) => c.statement.startsWith("Feedback refers to"))?.cloze).toBe("Feedback");
    expect(cards.find((c) => c.statement.startsWith("Deliberate practice is"))?.cloze).toBe("Deliberate practice");
  });

  it("reads a page by what it holds, not by one word at its top (review round 1)", () => {
    expect(pageRole("Random error decreases when independent measurements are averaged across many trials. Systematic error remains even when a measurement is repeated many times.", "Sources of Error")).toBe("body");
    expect(pageRole("Index Funds Passive funds track the composition of a benchmark to match its returns. They charge lower fees because nobody picks the stocks.")).toBe("body");
    expect(pageRole("Notes on Photosynthesis Plants turn light, water and carbon dioxide into sugar. The oxygen we breathe is a by-product of this reaction.")).toBe("body");
    expect(pageRole("Contents of a cell include the nucleus, which holds the DNA, and the mitochondria, which release energy from food.")).toBe("body");
    const railroads =
      "Railroad expansion brought inland towns into national markets (Miller et al., 1872; Carter et al., 1881). Increased access to distant markets lowered the cost of imported tools (Hughes et al., 1890; Hill et al., 1895). By 1905, locally owned stores faced competition from national chains, as shown by a University Press survey.";
    expect(pageRole(railroads)).toBe("body");
    const recipe =
      "Keep the oil warm so the spices release their aroma before serving.\nFor four servings use 2 cups rice, 4 cups stock, 3 cloves garlic, 2 tablespoons oil, 1 teaspoon paprika, and 1 teaspoon salt\nFor eight servings use 4 cups rice, 8 cups stock, 6 cloves garlic, 4 tablespoons oil, 2 teaspoons paprika, and 2 teaspoons salt";
    expect(pageRole(recipe)).toBe("body");
    // The real parts still are what they are.
    expect(pageRole(BOOK.notes)).toBe("notes");
    expect(pageRole(BOOK.index)).toBe("index");
    expect(pageRole(BOOK.contents)).toBe("contents");
  });

  it("keeps a claim that names a keyword or points back, without the pointer", () => {
    expect(sentenceWeight("Copyright protects original expression but does not protect the underlying facts or ideas.")).toBeGreaterThan(0);
    expect(sentenceWeight("Thanks to the printing press, books became cheap enough for ordinary families.")).toBeGreaterThan(0);
    expect(withoutPointers("As we saw in Chapter 1, coastal wetlands reduce storm surges by slowing incoming water.")).toBe("Coastal wetlands reduce storm surges by slowing incoming water.");
    expect(withoutPointers("As discussed earlier, sleep strengthens new memories.")).toBe("Sleep strengthens new memories.");
    expect(withoutPointers("Most cells divide by mitosis (see Figure 3) before they specialize.")).toBe("Most cells divide by mitosis before they specialize.");
    expect(withoutPointers("Wetlands slow storm surges.")).toBe("Wetlands slow storm surges.");
    const built = buildOffline({ title: "Coasts" }, [
      { id: "a", text: "As we saw in Chapter 1, coastal wetlands reduce storm surges by slowing incoming water. Copyright protects original expression but does not protect the underlying facts or ideas." },
    ]);
    const statements = built.lessons.flatMap((l) => l.cards.map((c) => c.statement));
    expect(statements).toContain("Coastal wetlands reduce storm surges by slowing incoming water.");
    expect(statements.some((t) => t.startsWith("Copyright protects"))).toBe(true);
  });

  it("blanks the name a definition gives, not its description", () => {
    expect(definedTerm("The bending of light is called refraction when it passes from air into water.")).toBe("refraction");
    expect(definedTerm("This effect is known as the Doppler effect.")).toBe("Doppler effect");
    expect(definedTerm("The placebo effect refers to an improvement that comes from expecting one.")).toBe("placebo effect");
    expect(definedTerm("Deliberate practice is the habit of working at the edge of your ability.")).toBe("Deliberate practice");
    const text = "The bending of light is called refraction when it passes from air into water.";
    for (const type of ["book", "class"] as const) {
      const cards = buildProject({ title: "Light", type }, [{ id: "p", text }]).lessons.flatMap((l) => l.cards);
      expect(cards.find((c) => c.statement.startsWith("The bending"))?.cloze, type).toBe("refraction");
    }
  });

  it("never lets a story outrank three ideas", () => {
    expect(sentenceWeight("One afternoon the first thing I saw was a silver balloon tied to the bakery door.")).toBeLessThan(1);
    const built = buildOffline({ title: "Eclipses" }, [
      {
        id: "e",
        text:
          "One afternoon the first thing I saw was a silver balloon tied to the bakery door. A lunar eclipse happens when the Earth passes directly between the Sun and the Moon. A total lunar eclipse occurs when the whole Moon falls inside the darkest part of Earth's shadow. A partial lunar eclipse occurs when only part of the Moon enters the darkest part of the shadow.",
      },
    ]);
    const statements = built.lessons.flatMap((l) => l.cards.map((c) => c.statement)).join(" ");
    expect(statements).not.toMatch(/silver balloon/);
    expect(statements).toMatch(/total lunar eclipse/);
  });

  it("starts a mixed book upload from the pages with its ideas", () => {
    const contents = Array.from({ length: 12 }, (_, i) => ({ id: `c${i}`, text: `Contents ${i + 1} Deep Ocean Currents and How They Carry Heat ${30 + i} Tides ${40 + i} Waves ${50 + i}` }));
    const body = { id: "b", text: "Sediment settles more quickly in still water because turbulence keeps particles suspended." };
    const pages = [...contents, body];
    const aside = asidePages(pages);
    expect(aside.size).toBe(12);
    expect(starterPageIds(pages.map((p) => p.id), new Set(), 12, aside)).toContain("b");
    // Find more ideas, likewise: the body page comes in the first bite.
    const now = new Date().toISOString();
    const lib = {
      projects: [{ id: "s", title: "Oceans", color: "blue", createdAt: now, focus: "ideas", quotesAsked: true, type: "book" }],
      pages: pages.map((p, i) => ({ ...p, projectId: "s", kind: "photo", createdAt: new Date(Date.parse(now) + i).toISOString() })),
      webStudy: { schema: 1, unbuilt: Object.fromEntries(pages.map((p) => [p.id, { projectId: "s", at: now }])) },
    } as unknown as Library;
    expect(nextBite(lib, "s", 12)).toContain("b");
  });

  it("makes no picture card from a photo of the copyright page", () => {
    const pages = [
      { id: "body", text: BOOK.intro },
      { id: "photo", kind: "photo" as const, image: "img-1", heading: "Copyright", text: "Copyright © 2024 by Dana Reyes. All rights reserved. No part of this book may be reproduced without written permission." },
    ];
    const built = buildProject({ title: "The Practice Effect", type: "book" }, pages);
    const pictured = built.lessons.flatMap((l) => (l.pictures ?? []).map((p) => p.pageId));
    expect(pictured).not.toContain("photo");
  });

  it("reads a page with a broken citation list at once (review round 2)", () => {
    const refs = Array.from({ length: 40 }, (_, i) => `Author${String.fromCharCode(65 + (i % 26))} et al., ${1850 + i}`).join("; ");
    const started = performance.now();
    pageRole(`Railroad expansion brought inland towns into national markets (${refs} and so on without the closing mark`);
    pageRole(`(${refs}`.repeat(5));
    expect(performance.now() - started).toBeLessThan(200);
  });

  it("keeps prose and recipes that look a little like notes, contents or an index", () => {
    expect(
      pageRole(
        "Notes on Photosynthesis Plants turn light into sugar, as a University Press study showed in 1997. Trials in 2004 confirmed that more light raises the rate. Later trials in 2012 found the rate levels off in very bright light.",
      ),
    ).toBe("body");
    expect(pageRole("Flour 2 Cups\nSugar 1 Cup\nMilk 3 Tablespoons\nButter 4 Tablespoons\nEggs 2 Large\nSalt 1 Pinch")).toBe("body");
    expect(
      pageRole(
        "Use 2–3 cloves garlic, 3–4 sprigs thyme, 4–5 tablespoons oil, 1–2 onions, 2–3 carrots, 1–2 bay leaves, 3–4 cups stock, 1–2 teaspoons salt and 2–3 potatoes",
      ),
    ).toBe("body");
  });

  it("cuts only the pointer, never the claim's subject", () => {
    expect(withoutPointers("As discussed in the previous chapter plants release oxygen through photosynthesis when light is available.")).toMatch(/^As discussed in the previous chapter plants release/);
    expect(withoutPointers("As discussed in the previous chapter, plants release oxygen through photosynthesis.")).toBe("Plants release oxygen through photosynthesis.");
    expect(withoutPointers("Leaves turn toward light (see Figure 3 (right panel)) during the day.")).toBe("Leaves turn toward light during the day.");
    expect(withoutPointers("Railroad expansion brought inland towns into national markets (Miller et al., 1872, p. 42).")).toBe("Railroad expansion brought inland towns into national markets.");
    expect(withoutPointers("The Treaty of Versailles (signed in June 1919) ended the war with Germany.")).toBe("The Treaty of Versailles (signed in June 1919) ended the war with Germany.");
    const cards = buildOffline({ title: "Markets" }, [
      { id: "h", text: "Railroad expansion brought inland towns into national markets (Miller et al., 1872, p. 42). An ISBN identifies a specific edition and format of a published work." },
    ]).lessons.flatMap((l) => l.cards.map((c) => c.statement));
    expect(cards).toContain("Railroad expansion brought inland towns into national markets.");
    expect(cards.some((c) => c.startsWith("An ISBN identifies"))).toBe(true);
    expect(sentenceWeight("ISBN 978-0-00-000000-0. Printed in the United States of America.")).toBe(0);
  });

  it("blanks the whole name, and a term in quotes is not dialogue", () => {
    expect(definedTerm("Water changing into vapor is known as evaporation even at temperatures below its boiling point.")).toBe("evaporation");
    expect(definedTerm("An object at rest stays at rest unless a force acts on it, which is known as Newton’s first law of motion.")).toBe("Newton’s first law of motion");
    expect(definedTerm("“Elasticity” refers to how much one economic quantity responds to a change in another.")).toBe("Elasticity");
    expect(sentenceWeight("“Elasticity” refers to how much one economic quantity responds to a change in another.")).toBeGreaterThan(1);
    expect(sentenceWeight("“What are you trying to fix?” my teacher asked.")).toBeLessThan(1);
  });

  it("makes no picture card from a lone photo of the copyright page", () => {
    const photo = { id: "photo", kind: "photo" as const, image: "img-1", text: "Copyright © 2024 by Dana Reyes. All rights reserved." };
    const built = buildProject({ title: "The Practice Effect", type: "book" }, [photo]);
    expect(built.lessons.flatMap((l) => l.pictures ?? [])).toEqual([]);
  });

  it("puts a book's ideas before starred front matter", () => {
    const photos = Array.from({ length: 12 }, (_, i) => ({ id: `f${i}`, text: "Copyright © 2024 by Dana Reyes. All rights reserved. ISBN 978-0-00-000000-0." }));
    const pages = [...photos, { id: "w", text: "Coastal wetlands reduce storm surges by slowing incoming water." }];
    const ids = starterPageIds(pages.map((p) => p.id), new Set(photos.map((p) => p.id)), 12, asidePages(pages));
    expect(ids).toContain("w");
  });

  it("reads very long or broken OCR in linear time (review round 3)", () => {
    const pad = " ".repeat(50 * 1024);
    const token = "a".repeat(50 * 1024);
    const started = performance.now();
    pageRole(`Photosynthesis${pad}matters.`);
    pageRole(`${token}@${token}`);
    withoutPointers(`Leaves turn${pad}(see Figure 3 ${pad} toward light.`);
    sentenceWeight(token);
    sentenceWeight(`${token}@${token}`);
    definedTerm(`${token} is called ${token}`);
    expect(performance.now() - started).toBeLessThan(300);
  });

  it("keeps a page in sentences, and a lesson about publishing, as study material", () => {
    expect(
      pageRole(
        "Notes on Photosynthesis A review published by a University Press in 1997 found that plants grown under brighter light made more sugar, and a follow-up study in 2004 showed that the gain stopped once the leaves could not use any more light.",
      ),
    ).toBe("body");
    expect(
      pageRole(
        "Copyright protects original expression but not the facts or ideas behind it. An ISBN identifies a specific edition and format of a book. Publishers print the copyright notice and the ISBN on the back of the title page, along with the Library of Congress data.",
      ),
    ).toBe("body");
    expect(pageRole(BOOK.copyright)).toBe("front");
  });

  it("keeps a claim whose pointer has no comma, and a claim with a cited page", () => {
    const built = buildOffline({ title: "Plants and railroads" }, [
      {
        id: "p",
        text: "As discussed in Chapter 2 plants release oxygen through photosynthesis when light is available. Railroads (de Vries, 1990, p. 42) expanded national markets by lowering transportation costs.",
      },
    ]);
    const statements = built.lessons.flatMap((l) => l.cards.map((c) => c.statement));
    expect(statements.some((s) => s.includes("plants release oxygen"))).toBe(true);
    expect(statements).toContain("Railroads expanded national markets by lowering transportation costs.");
  });

  it("keeps a place and date in parentheses, and the spaces around a cut", () => {
    expect(withoutPointers("The peace conference (Paris, 1919) established the framework for the League of Nations.")).toBe(
      "The peace conference (Paris, 1919) established the framework for the League of Nations.",
    );
    expect(withoutPointers("Leaves turn toward light(see Figure 3)during the day.")).toBe("Leaves turn toward light during the day.");
    expect(withoutPointers("Markets grew (Miller and Hughes, 1890) after the railroad came.")).toBe("Markets grew after the railroad came.");
  });

  it("knows a short book's contents and index by their heading and their lists", () => {
    expect(pageRole("Contents Preface 1 Introduction 4 Methods 7 Results 9")).toBe("contents");
    expect(pageRole("Index acids, 2–3 bases, 4–5 buffers, 6 cells, 1, 8 enzymes, 7–9")).toBe("index");
  });

  it("blanks a defined name that runs into a verb form, or sits in quotes with an apostrophe", () => {
    expect(definedTerm("This quantity is called acceleration measured in meters per second squared.")).toBe("acceleration");
    expect(definedTerm("“Newton’s first law of motion” refers to the tendency of objects to keep doing what they are doing.")).toBe("Newton’s first law of motion");
  });

  it("gives no picture card for a lone copyright photo in an other set either", () => {
    const photo = { id: "photo", kind: "photo" as const, image: "img-1", text: "Copyright © 2024 by Dana Reyes. All rights reserved." };
    expect(buildProject({ title: "Misc", type: "other" }, [photo]).lessons.flatMap((l) => l.pictures ?? [])).toEqual([]);
  });

  it("orders Find more ideas as the starter does: starred first among the ideas", () => {
    const now = "2026-12-05T12:00:00.000Z";
    const pages = [
      { id: "cr", text: BOOK.copyright },
      { id: "plain", text: "Coastal wetlands reduce storm surges by slowing incoming water." },
      { id: "star", text: "Mangrove roots trap sediment and build up the shoreline over time." },
    ];
    const lib = {
      projects: [{ id: "s", title: "Coasts", color: "blue", createdAt: now, focus: "ideas", quotesAsked: true, type: "book" }],
      pages: pages.map((p, i) => ({ ...p, projectId: "s", kind: "photo", createdAt: new Date(Date.parse(now) + i).toISOString() })),
      webStudy: {
        schema: 1,
        unbuilt: Object.fromEntries(pages.map((p) => [p.id, { projectId: "s", at: now }])),
        choices: { "star:0": { d: "star", at: now } },
      },
    } as unknown as Library;
    expect(nextBite(lib, "s", 1)).toEqual(["star"]);
    expect(starterPageIds(["cr", "plain", "star"], new Set(["star"]), 1, asidePages(pages))).toEqual(["star"]);
  });

  it("splits 50 KB of dots in linear time and builds from it (review round 4)", () => {
    const started = performance.now();
    buildOffline({ title: "Dots" }, [{ id: "d", text: `Notes\n${".".repeat(50000)} end` }]);
    buildOffline({ title: "Initials" }, [{ id: "i", text: "A. ".repeat(15000) + "Wetlands slow storm surges by holding water back." }]);
    expect(performance.now() - started).toBeLessThan(500);
  });

  it("keeps a lesson that quotes a notice, a list headed 'Contents of', and places with years", () => {
    expect(
      pageRole("The notice © 2024 credits the author. The words all rights reserved do not create additional rights under the law. Authors retain copyright automatically when they record original work."),
    ).toBe("body");
    expect(pageRole("Contents of the buffer kit\nSodium chloride 1\nMagnesium sulfate 2\nPotassium chloride 3\nKeep samples refrigerated before adding the indicator solution.")).toBe("body");
    expect(withoutPointers("The treaties (Paris, 1919; Lausanne, 1923) redrew national borders after the war.")).toBe("The treaties (Paris, 1919; Lausanne, 1923) redrew national borders after the war.");
  });

  it("keeps a parenthesis that is part of the claim, and code spacing", () => {
    expect(withoutPointers("The matcher must normalize whitespace before checking equality (compare strings case-insensitively).")).toBe(
      "The matcher must normalize whitespace before checking equality (compare strings case-insensitively).",
    );
    expect(withoutPointers("The shell test `[ ! -f path ]` succeeds only when the file is absent.")).toBe("The shell test `[ ! -f path ]` succeeds only when the file is absent.");
  });

  it("keeps a defined name's last word, and a sentence about a link", () => {
    expect(definedTerm("The process of training a model on labeled examples is called supervised learning.")).toBe("supervised learning");
    expect(sentenceWeight("Use `https://example.com` as a test origin because browser origins include the scheme.")).toBeGreaterThan(0);
    expect(sentenceWeight("See https://doi.org/10.0000/example for the full data set and the code.")).toBe(0);
    expect(sentenceWeight("For more, visit www.example.com and download the worksheets for this chapter.")).toBe(0);
  });

  it("reads a run of unclosed quotation marks once (review round 5)", () => {
    const started = performance.now();
    buildOffline({ title: "Quotes" }, [{ id: "q", text: `${"“".repeat(100000)} Wetlands slow storm surges by holding water back.` }]);
    buildOffline({ title: "Marks" }, [{ id: "m", text: `${"\"“".repeat(25000)} Wetlands slow storm surges by holding water back.` }]);
    buildOffline({ title: "Ends" }, [{ id: "e", verbatim: true, text: `Wetlands slow storm surges ${"'".repeat(50000)}x` }]);
    expect(performance.now() - started).toBeLessThan(500);
  });

  it("keeps quoted notices, a 'Contents of' list, a long see-also, a link with a reason (review round 5)", () => {
    expect(
      pageRole(
        "A copyright page opens with a notice such as “Copyright © 2024 by Dana Reyes”. The phrase “all rights reserved” often follows it, though it adds no rights under modern law. Authors hold copyright from the moment they record original work.",
      ),
    ).toBe("body");
    expect(sentenceWeight("The notice © 2024 credits the author and identifies the year of publication.")).toBeGreaterThan(0);
    expect(sentenceWeight("© 2024 Pearson Education, Inc.")).toBe(0);
    expect(sentenceWeight("Copyright © 2024 by Dana Reyes and the Northfield Books editorial team, with every right reserved for the publisher.")).toBe(0);
    expect(
      pageRole(
        "Contents of the buffer kit\nSodium chloride solution 10\nMagnesium sulfate solution 20\nPotassium chloride solution 30\nTris base buffer 40\nGlycerol stock 50\nKeep samples refrigerated before adding the indicator solution",
      ),
    ).toBe("body");
    expect(withoutPointers("The soil must stay moist throughout germination (see Figure 3 for a dry period of two full days that triggers dormancy).")).toBe(
      "The soil must stay moist throughout germination (see Figure 3 for a dry period of two full days that triggers dormancy).",
    );
    expect(sentenceWeight("Go to https://example.com over HTTP because automatic redirection cannot encrypt the first request.")).toBeGreaterThan(0);
    expect(definedTerm("The process of training a model on labeled examples is called supervised learning because each example has a target.")).toBe("supervised learning");
    expect(definedTerm("Acceleration is often called the rate of change measured in metres per second squared.")).toBe("rate of change");
    expect(withoutPointers("Wetlands hold floodwater outside cities during storms (see Figure 3) (Miller et al., 1872).")).toBe("Wetlands hold floodwater outside cities during storms.");
  });
});
