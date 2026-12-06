import { beforeEach, describe, expect, it, vi } from "vitest";
import { emptyLibrary } from "@/engine/library";
import { newSrs } from "@/engine/srs";
import type { Card, Library } from "@/engine/types";

// Spec 13.6: lessons are written in the background, one at a time; ahead of time only when a write is really sent.
const access = vi.hoisted(() => ({ now: "on" as "on" | "sign_in" | "off", written: null as null | { id: string }[] }));
vi.mock("./ai", () => ({
  aiAccess: async () => access.now,
  writeConcepts: async (_l: unknown, _p: unknown, cards: { id: string }[]) =>
    access.written ? cards.map((c) => ({ id: c.id, concept: "Sleep", question: "Why sleep?", answer: "Memory", distractors: ["Food", "Noise", "Light"], falseStatement: "" })) : null,
}));
import { queueWrites, setWriterForTests } from "./question-writer";

const NOW = new Date("2026-12-05T12:00:00Z");
const card = (i: number): Card => ({
  id: `c${i}`,
  lessonId: "l1",
  projectId: "p",
  kind: "fact",
  statement: `Statement ${i} says something worth remembering here.`,
  cloze: "remembering",
  question: "",
  answer: "",
  distractors: ["a", "b", "c"],
  falseStatement: "",
  srs: newSrs(NOW),
});
const start = (): Library => ({
  ...emptyLibrary(),
  projects: [{ id: "p", title: "Sleep", color: "blue", createdAt: NOW.toISOString(), focus: "ideas", quotesAsked: true, type: "book" } as Library["projects"][number]],
  lessons: [{ id: "l1", projectId: "p", title: "Sleep", summary: "", kind: "theme", order: 0, level: 0, sessions: 0 }],
  cards: [0, 1, 2, 3].map(card),
});

let stored: Library;
let epoch = "e1";
beforeEach(() => {
  stored = start();
  epoch = "e1";
  access.now = "on";
  access.written = null;
  setWriterForTests({
    resetEpoch: () => epoch,
    readStored: async () => stored,
    commitChange: async (fn, since) => {
      if (since !== epoch) throw new Error("change_stopped");
      stored = fn(stored);
      return stored;
    },
  });
});

describe("the background question writer (13.6)", () => {
  it("never marks a lesson ahead of time when no write would be sent", async () => {
    access.now = "sign_in";
    await queueWrites(["l1"]);
    expect(stored.lessons[0].conceptsWritten).toBeUndefined();
    expect(stored.events.filter((e) => e.name === "questions_written")).toHaveLength(0);
  });

  it("never marks a lesson ahead of time when the writer gives no answer, and opening it still marks it", async () => {
    access.now = "on";
    access.written = null;
    await queueWrites(["l1"]);
    expect(stored.lessons[0].conceptsWritten).toBeUndefined();
    await queueWrites(["l1"], true);
    expect(stored.lessons[0].conceptsWritten).toBe(true);
    expect(stored.events.at(-1)).toMatchObject({ name: "questions_written", props: { source: "none" } });
  });

  it("marks an opened lesson even with no writer, as before", async () => {
    access.now = "off";
    await queueWrites(["l1"], true);
    expect(stored.lessons[0].conceptsWritten).toBe(true);
    expect(stored.events.at(-1)).toMatchObject({ name: "questions_written", props: { source: "none", count: 0 } });
  });

  it("applies a write ahead of time once", async () => {
    access.written = [];
    await queueWrites(["l1"]);
    await queueWrites(["l1"]);
    expect(stored.cards.every((c) => c.question === "Why sleep?")).toBe(true);
    expect(stored.events.filter((e) => e.name === "questions_written")).toHaveLength(1);
  });

  it("drops a write that comes back after a Reset", async () => {
    access.written = [];
    const reads = stored;
    setWriterForTests({
      resetEpoch: () => "e1",
      readStored: async () => reads,
      commitChange: async () => {
        throw new Error("change_stopped");
      },
    });
    await queueWrites(["l1"], true);
    expect(stored.lessons[0].conceptsWritten).toBeUndefined();
  });
});
