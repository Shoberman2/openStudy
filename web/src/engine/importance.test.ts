import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import sample from "../data/sample-library.json";
import notes from "../../../shared/fixtures/apple-notes.json";
import { buildOffline } from "./builder";
import { pageRole, sentenceWeight, studyPages } from "./importance";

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
    expect(sentenceWeight("As we saw in Chapter 1, repetition alone does not build skill.")).toBe(0);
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
});
