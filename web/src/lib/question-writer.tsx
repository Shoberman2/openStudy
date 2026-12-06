"use client";

// Questions never wait (spec 13.6): a model writes a lesson's questions in the background, ahead of the
// lessons coming up and after a lesson's first open, never while the learner waits on a lesson. One
// lesson is written at a time, across tabs too; a write that comes back after a Reset is dropped.
import { useEffect, useMemo, useRef } from "react";
import { aheadLessons, applyWrittenConcepts, needsWrittenConcepts, stillCurrent, writerInput, writerPages } from "@/engine/written";
import type { Library } from "@/engine/types";
import { aiAccess, writeConcepts } from "./ai";
import { useLibrary } from "./store";

type Writer = {
  resetEpoch: () => string | undefined;
  readStored: (since: string | undefined) => Promise<Library>;
  commitChange: (fn: (lib: Library) => Library, since: string | undefined) => Promise<Library>;
};

/**
 * `opened`: the lesson was opened, so it is marked whatever happens (as before 2026-12-05). A lesson
 * written ahead is marked only when the writer answers: never because no request went out.
 */
type Job = { id: string; opened: boolean; since?: string; known: boolean };

const queue: Job[] = [];
let current: Job | null = null;
let writer: Writer | null = null;
/** Lessons this tab tried to write ahead without an answer: not tried ahead again until a reload. */
const triedAhead = new Set<string>();

/** Queues lessons to be written, once each; the queue runs one lesson at a time. Resolves when this call's run ends. */
export function queueWrites(ids: string[], opened = false): Promise<void> {
  for (const id of ids) {
    // The reset epoch is read when the job is queued: a job from before a Reset never touches the library after it.
    const since = writer?.resetEpoch();
    const same = (j: Job) => j.id === id && (!writer || !j.known || j.since === since);
    const queued = current && same(current) ? current : queue.find(same);
    if (queued) queued.opened ||= opened;
    else if (opened || !triedAhead.has(id)) queue.push({ id, opened, since, known: !!writer });
  }
  return drain();
}

/** Tests only: the library the queue reads and writes, with nothing queued or tried yet. */
export function setWriterForTests(w: Writer | null): void {
  writer = w;
  queue.length = 0;
  triedAhead.clear();
}

/** Two tabs never pay for the same lesson: each write holds a lock every tab of this site shares. */
async function withLock(fn: () => Promise<void>): Promise<void> {
  if (typeof navigator !== "undefined" && navigator.locks) await navigator.locks.request("openstudy.questions", async () => await fn());
  else await fn();
}

async function writeOne(w: Writer, job: Job): Promise<void> {
  const id = job.id;
  const since = job.known ? job.since : w.resetEpoch();
  // What every tab has stored, read under the lock: another tab may have written this lesson already.
  const lib = await w.readStored(since);
  const lesson = lib.lessons.find((l) => l.id === id);
  const project = lesson && lib.projects.find((p) => p.id === lesson.projectId);
  if (!lesson || !project || !needsWrittenConcepts(lib, id)) return;
  const sent = writerInput(lib, id);
  const written = await writeConcepts({ title: lesson.title }, { title: project.title, type: project.type }, sent, writerPages(lib, id));
  // Ahead of time, no answer (signed out meanwhile, a limit, a failure) leaves the lesson as it was. Read
  // after the wait: the lesson may have been opened meanwhile.
  if (!written && !job.opened) {
    triedAhead.add(id);
    return;
  }
  // Applied to what is stored now: only if the lesson still needs it, and only to cards that still say what was sent.
  await w.commitChange(
    (stored) => (needsWrittenConcepts(stored, id) ? applyWrittenConcepts(stored, id, stillCurrent(stored, id, sent, written ?? []), written ? "server" : "none") : stored),
    since,
  );
}

async function drain(): Promise<void> {
  if (current) return;
  while (queue.length && writer) {
    const w = writer;
    const job = queue.shift()!;
    current = job;
    try {
      // Ahead of time, only when a write can be sent (saves taking the lock for nothing).
      if (!job.opened && (await aiAccess()) !== "on" && !job.opened) continue;
      await withLock(() => writeOne(w, job));
    } catch {
      // A Reset since the write began, or storage failed: the lesson is tried again later.
    } finally {
      current = null;
    }
  }
}

/** Mounted once in the app: writes ahead the lessons coming up whenever a writer is on. */
export function QuestionWriter() {
  const { lib, ready, resetEpoch, readStored, commitChange } = useLibrary();
  const latest = useRef(lib);
  useEffect(() => {
    latest.current = lib;
  }, [lib]);

  // Only once the library is loaded: before that, a queued lesson would look missing and be dropped.
  useEffect(() => {
    if (!ready) return;
    writer = { resetEpoch, readStored, commitChange };
    void drain();
    return () => {
      writer = null;
    };
  }, [ready, resetEpoch, readStored, commitChange]);

  // The lessons coming up change when a set is built and when a lesson is studied, not when a writer
  // marks one: so one pass writes a few lessons, not the whole plan.
  const progress = useMemo(() => lib.lessons.map((l) => `${l.id}:${l.level}:${l.sessions}`).join("|"), [lib.lessons]);
  useEffect(() => {
    if (!ready) return;
    let alive = true;
    void aiAccess().then((access) => {
      if (alive && access === "on") void queueWrites(aheadLessons(latest.current, new Date(), triedAhead));
    });
    return () => {
      alive = false;
    };
  }, [ready, progress]);

  return null;
}
