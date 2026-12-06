"use client";

// Questions never wait (spec 13.6): a model writes a lesson's questions in the background, ahead of the
// lessons coming up and after a lesson's first open, never while the learner waits on a lesson. One
// lesson is written at a time; a write that comes back after a Reset is dropped.
import { useEffect, useRef } from "react";
import { aheadLessons, applyWrittenConcepts, needsWrittenConcepts, stillCurrent, writerInput, writerPages } from "@/engine/written";
import type { Library } from "@/engine/types";
import { smartOrganizeOn, writeConcepts } from "./ai";
import { useLibrary } from "./store";

type Writer = {
  lib: () => Library;
  resetEpoch: () => string | undefined;
  commitChange: (fn: (lib: Library) => Library, since: string | undefined) => Promise<Library>;
};

const queue: string[] = [];
let current: string | null = null;
let writer: Writer | null = null;

/** Queues lessons to be written, once each; the queue runs one lesson at a time. */
export function queueWrites(ids: string[]): void {
  for (const id of ids) if (id !== current && !queue.includes(id)) queue.push(id);
  void drain();
}

async function drain(): Promise<void> {
  if (current) return;
  while (queue.length && writer) {
    const w = writer;
    const id = queue.shift()!;
    const lib = w.lib();
    const lesson = lib.lessons.find((l) => l.id === id);
    const project = lesson && lib.projects.find((p) => p.id === lesson.projectId);
    if (!lesson || !project || !needsWrittenConcepts(lib, id)) continue;
    current = id;
    try {
      const since = w.resetEpoch();
      const sent = writerInput(lib, id);
      const written = await writeConcepts({ title: lesson.title }, { title: project.title, type: project.type }, sent, writerPages(lib, id));
      // Applied to what is stored now: only if the lesson still needs it, and only to cards that still say what was sent.
      await w.commitChange(
        (stored) => (needsWrittenConcepts(stored, id) ? applyWrittenConcepts(stored, id, stillCurrent(stored, id, sent, written ?? []), written ? "server" : "none") : stored),
        since,
      );
    } catch {
      // A Reset since the write began, or storage failed: the lesson is tried again later.
    } finally {
      current = null;
    }
  }
}

/** Mounted once in the app: writes ahead the lessons coming up whenever a writer is on. */
export function QuestionWriter() {
  const { lib, ready, resetEpoch, commitChange } = useLibrary();
  const latest = useRef(lib);
  useEffect(() => {
    latest.current = lib;
  }, [lib]);

  useEffect(() => {
    writer = { lib: () => latest.current, resetEpoch, commitChange };
    void drain();
    return () => {
      writer = null;
    };
  }, [resetEpoch, commitChange]);

  // Lessons change when a set is built and when a lesson levels up: that is when the next ones change.
  const lessons = lib.lessons;
  useEffect(() => {
    if (!ready) return;
    let alive = true;
    void smartOrganizeOn().then((on) => {
      if (alive && on) queueWrites(aheadLessons(latest.current));
    });
    return () => {
      alive = false;
    };
  }, [ready, lessons]);

  return null;
}
