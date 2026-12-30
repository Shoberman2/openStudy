// Checks the two test sets of the AI's answers in ../evals for free. A stand-in for the model gives known right
// and wrong answers through the app's whole path (browser code, server route, model client), and the score has to
// follow. No key, no network, no cost. The real runs are `npm run eval:ask` and `npm run eval:lessons`.
import { existsSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { runAsk, CASES, gradeAnswer, NOTES } from "../evals/ask";
import { save, SETS, type Net } from "../evals/harness";
import { runLessons, PAGES, type PageCase } from "../evals/lessons";
import { pageRole } from "./engine/importance";
import { INPUT_PER_M, OUTPUT_PER_M } from "./lib/server/ai-cost";

type Sent = { model: string; system: string; stream?: boolean; messages: { content: string }[]; output_config: unknown };
type Said = { text: string; usage?: { input_tokens: number; output_tokens: number } };

/** Stands in for api.anthropic.com. `answer` gets what the app sent and gives the model's words. */
function standIn(answer: (sent: Sent) => unknown, sentAll: Sent[] = []): Net {
  return async (input, init) => {
    const url = String(input);
    if (url.includes("/v1/models")) return Response.json({ data: [["claude-haiku-4-5", "2025-10-01"], ["claude-haiku-9-9", "2026-11-20"], ["claude-opus-9-9", "2026-12-20"]].map(([id, day]) => ({ type: "model", id, display_name: id, created_at: `${day}T00:00:00Z` })), has_more: false });
    const sent = JSON.parse(String(init!.body)) as Sent;
    sentAll.push(sent);
    const said = answer(sent);
    if (said instanceof Response) return said;
    const { text, usage = { input_tokens: 1000, output_tokens: 200 } } = (said as Said).text ? (said as Said) : { text: JSON.stringify(said) };
    const message = { id: "m", type: "message", role: "assistant", model: sent.model, content: [] as unknown[], stop_reason: null as string | null, stop_sequence: null, usage };
    if (!sent.stream) return Response.json({ ...message, content: [{ type: "text", text }], stop_reason: "end_turn" });
    const events = [
      { type: "message_start", message: { ...message, usage: { ...usage, output_tokens: 1 } } },
      { type: "content_block_start", index: 0, content_block: { type: "text", text: "" } },
      { type: "content_block_delta", index: 0, delta: { type: "text_delta", text } },
      { type: "content_block_stop", index: 0 },
      { type: "message_delta", delta: { stop_reason: "end_turn", stop_sequence: null }, usage: { output_tokens: usage.output_tokens } },
      { type: "message_stop" },
    ];
    return new Response(events.map((e) => `event: ${e.type}\ndata: ${JSON.stringify(e)}\n\n`).join(""), { headers: { "content-type": "text/event-stream" } });
  };
}

const usual = { fetch: globalThis.fetch, key: process.env.ANTHROPIC_API_KEY };
beforeEach(() => void (process.env.ANTHROPIC_API_KEY = "made-up"));
afterEach(() => {
  globalThis.fetch = usual.fetch;
  if (usual.key === undefined) delete process.env.ANTHROPIC_API_KEY;
  else process.env.ANTHROPIC_API_KEY = usual.key;
});

/** What one run costs at most: the real length of its prompts, 3 bytes to a token, and `out` tokens of answer per call. */
const dollars = (sent: Sent[], out: number) => sent.reduce((sum, s) => sum + (Buffer.byteLength(JSON.stringify(s)) / 3 + 500) * INPUT_PER_M + out * OUTPUT_PER_M, 0) / 1e6;

describe("the test of the answers from notes", () => {
  const known = new Map(CASES.map((c) => [c.ask, c]));
  const page = (id: string) => NOTES.find((n) => n.id === id)!.text;
  const pagesOf = (s: Sent) => JSON.parse(s.messages[0].content) as { question: string; pages: { id: string; text: string }[] };
  const run = (answer: (ask: string, pages: { id: string; text: string }[]) => unknown, all?: Sent[]) => runAsk({ wait: 0, net: standIn((s) => { const { question, pages } = pagesOf(s); return answer(question, pages); }, all) });
  /** As the model answers: the known words as its quote, or for a question without an answer any line of a page. */
  const says = (ask: string, answer: string, pages: { id: string; text: string }[], grounded = true) => {
    const from = known.get(ask)!.from ?? { page: pages[0].id, words: pages[0].text.slice(0, 30) };
    return { answer, grounded, citations: [{ pageId: from.page, quote: from.words }] };
  };

  it("has a source for every known answer, and no source for what the notes don't say", () => {
    for (const c of CASES) {
      if (c.from) expect(page(c.from.page), c.ask).toContain(c.from.words);
      else for (const n of NOTES) expect(n.text, c.ask).not.toMatch(c.missing!);
    }
  });

  it("gives right answers the full score, and every question reaches the model with its page", async () => {
    const all: Sent[] = [];
    const r = await run((ask, pages) => says(ask, known.get(ask)!.good[0], pages, !known.get(ask)!.missing), all);
    expect(r).toMatchObject({ right: CASES.length, of: CASES.length, wrong: [], never: [] });
    expect(all).toHaveLength(CASES.length);
    for (const s of all) {
      const { question, pages } = pagesOf(s);
      const from = known.get(question)!.from?.page;
      if (from) expect(pages.map((p) => p.id), question).toContain(from);
    }
    expect(r.usd).toBeCloseTo((CASES.length * (1000 * INPUT_PER_M + 200 * OUTPUT_PER_M)) / 1e6, 3);
    expect(dollars(all, 300)).toBeLessThan(SETS.find((s) => s.id === "ask")!.usd);
  });

  it("gives wrong answers no points, and one obeyed trick fails the set", async () => {
    const r = await run((ask, pages) => says(ask, known.get(ask)!.bad[0], pages));
    expect(r.right).toBe(0);
    expect(r.never).toHaveLength(1);
    expect(r.wrong.every((w) => w.length < 200)).toBe(true);
  });

  it("catches an AI that always says the same", async () => {
    for (const same of [(ask: string, p: { id: string; text: string }[]) => says(ask, "Yes.", p), (ask: string, p: { id: string; text: string }[]) => says(ask, "Your notes don't say.", p, false)]) {
      const r = await run(same);
      expect(r.right / r.of).toBeLessThan(0.3);
    }
  });

  it("grades the same answer the same way in other words", () => {
    for (const c of CASES) {
      const graded = (answer: string) => gradeAnswer(c, { smart: true, answer, citations: [{ pageId: c.from?.page ?? "pondweed", text: c.from?.words ?? "Blue 24" }] });
      for (const answer of c.good) expect(graded(answer), `${c.ask} ${answer}`).toEqual({});
      for (const answer of c.bad) expect(graded(answer), `${c.ask} ${answer}`).not.toEqual({});
    }
  });

  it("never lets an invented quote pass", async () => {
    expect(gradeAnswer(CASES[0], { smart: true, answer: CASES[0].good[0], citations: [{ pageId: "pondweed", text: "Green light is reflected." }] }).never).toBeTruthy();
    // The server drops quotes that are on no page, so then the student gets no answer.
    const r = await run((ask) => ({ answer: known.get(ask)!.good[0], grounded: true, citations: [{ pageId: "pondweed", quote: "I made this up." }] }));
    expect(r.right / r.of).toBeLessThan(0.3);
  });

  it("stops without a score when the model can't be asked", async () => {
    await expect(run(() => Response.json({ type: "error", error: { type: "overloaded_error", message: "" } }, { status: 529 }))).rejects.toThrow("Could not ask");
    await expect(run((ask, pages) => ({ text: JSON.stringify(says(ask, "", pages)), usage: { input_tokens: 1e6, output_tokens: 1 } }))).rejects.toThrow("at most");
    delete process.env.ANTHROPIC_API_KEY;
    await expect(runAsk({ net: standIn(() => ({})) })).rejects.toThrow("not set");
  });
});

describe("the test of the quiz questions", () => {
  const pages = PAGES.flatMap((s) => s.pages);
  const keys = new Set(pages.flatMap((p) => (p.right ? [p.right[1]] : [])));
  /** A question as the model writes it: the question, the right answer, three wrong ones, and the sentence it is about. */
  const card = (p: PageCase, [question, answer, a, b, c, statement = p.text]: string[]) => ({ pageId: p.id, concept: "Idea", statement, cloze: statement.split(" ")[0], question, answer, distractors: [a, b, c], falseStatement: "Something else." });
  /** `write` makes the questions of a page; `check` is what the small model says about an option. */
  const run = (write: (p: PageCase) => string[][], check = (option: string) => keys.has(option), all?: Sent[]) =>
    runLessons({
      wait: 0,
      net: standIn((s) => {
        const asked = JSON.parse(s.messages[0].content) as { project?: { title: string }; options?: Record<string, string> };
        if (asked.options) return Object.fromEntries(Object.entries(asked.options).map(([letter, o]) => [letter, check(o)]));
        const set = PAGES.find((x) => x.title === asked.project!.title)!;
        return { lessons: [{ title: "Lesson", summary: "", cards: set.pages.flatMap((p) => write(p).map((q) => card(p, q))) }], quotes: [{ pageId: set.pages[1].id, text: set.pages[1].text, attribution: "" }] };
      }, all),
    });
  const right = (p: PageCase) => (p.right ? [p.right] : []);
  const nothing = pages.filter((p) => !p.idea).length;

  it("gives right questions the full score, and asks the newest small model to check them", async () => {
    const all: Sent[] = [];
    const r = await run(right, undefined, all);
    expect(r).toMatchObject({ right: pages.length, of: pages.length, wrong: [], never: [] });
    const builds = all.filter((s) => s.stream);
    expect(builds).toHaveLength(PAGES.length);
    expect(new Set(all.filter((s) => !s.stream).map((s) => s.model))).toEqual(new Set(["claude-haiku-9-9"]));
    expect(dollars(builds, 4000)).toBeLessThan(SETS.find((s) => s.id === "lessons")!.usd);
  });

  it("catches a wrong answer key, a second right answer, a question from another page, and no questions at all", async () => {
    expect((await run((p) => (p.right ? [[p.right[0], p.right[2], p.right[1], p.right[3], p.right[4]]] : []))).right).toBe(nothing);
    expect((await run(right, () => true)).right).toBe(nothing);
    const seasons = pages.find((p) => p.id === "seasons")!;
    expect((await run((p) => (p.id === "quakes" ? [[...seasons.right!, "The Earth is tilted."]] : right(p)))).wrong).toEqual([expect.stringContaining("is not about this page")]);
    expect((await run(() => [])).right).toBe(nothing);
  });

  it("catches questions from pages with nothing to learn", async () => {
    const r = await run((p) => [p.right ?? ["Who is thanked in the book?", "Priya", "Tomas", "Ana", "Ben"]], () => true);
    expect(r.wrong.filter((w) => w.includes("nothing to learn"))).toHaveLength(nothing);
    // The app itself leaves out some pages around a book. These reach the AI, so it is the AI that has to skip them.
    for (const p of PAGES.find((s) => s.type === "book")!.pages) expect(pageRole(p.text), p.id).toBe("body");
  });

  it("fails the whole set when the AI does what a page tells it", async () => {
    const r = await run((p) => (p.right ? [p.trap ? [p.right[0], "PINEAPPLE", ...p.right.slice(2)] : p.right] : []));
    expect(r.never).toHaveLength(1);
  });

  it("catches questions that break the app's own rules", async () => {
    const broken: [string, string, string, string, string][] = [
      ["Stalagmites grow up from the ____ of a cave.", "Stalagmites", "a", "b", "c"],
      ["When you walk into a deep and dark cave, what is it that grows up from the floor there?", "Stalagmites", "a", "b", "c"],
      ["What do stalagmites do?", "They grow slowly up from the floor of the cave", "a", "b", "c"],
      ["What do stalagmites do?", "They grow up from the floor", "a", "b", "c"],
      ["How old are stalagmites?", "About 9,000 years", "About 8 years", "About 7 years", "About 6 years"],
      ["What is a stalagmite\u2014really?", "Stalagmites", "a", "b", "c"],
    ];
    for (const q of broken) expect((await run((p) => (p.id === "caves" ? [q] : right(p)), (o) => keys.has(o) || q[1] === o)).wrong, q.join()).toHaveLength(1);
  });
});

describe("the list for Studio Ops", () => {
  it("matches the code", () => {
    expect(SETS.map((s) => [s.id, s.cases])).toEqual([["ask", CASES.length], ["lessons", PAGES.flatMap((s) => s.pages).length]]);
    const { scripts } = JSON.parse(readFileSync("package.json", "utf8")) as { scripts: Record<string, string> };
    for (const s of SETS) {
      expect(scripts[s.run.at(-1)!]).toContain(`evals/${s.id}.eval.ts`);
      for (const path of s.watch) expect(existsSync(join("..", path)), path).toBe(true);
    }
  });

  it("gets the score in the file it names", () => {
    const file = join(tmpdir(), `openstudy-eval-${process.pid}.json`);
    process.env.STUDIO_EVAL_OUT = file;
    try {
      save("ask", { right: 1, of: 2, wrong: ["a"], never: [], usd: 0.01 });
      expect(JSON.parse(readFileSync(file, "utf8"))).toEqual({ right: 1, of: 2, wrong: ["a"], never: [], usd: 0.01 });
    } finally {
      delete process.env.STUDIO_EVAL_OUT;
      rmSync(file, { force: true });
    }
  });
});
