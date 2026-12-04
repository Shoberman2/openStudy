import { describe, expect, it } from "vitest";
import { applyDelta, diffLibrary, restrictDelta, touchedBy } from "./delta";
import { emptyLibrary, exportLibrary, normalizeLibrary } from "./library";
import {
  appendPilotEvent,
  dailyActivity,
  exportPilotRun,
  opaqueId,
  openRun,
  PILOT_CAP,
  prunePilot,
  recordActivity,
  startPilot,
  stopPilot,
  studyDays,
} from "./pilot";
import type { Library } from "./types";

const at = (iso: string) => new Date(iso);
const T0 = at("2026-12-04T15:00:00.000Z");
const enrolled = (): Library => startPilot(emptyLibrary(), T0, "run1");

describe("pilot log (spec 23)", () => {
  it("records nothing until the device joins", () => {
    const lib = emptyLibrary();
    expect(appendPilotEvent(lib, "drill_started", { items: 3 }, T0, "e1")).toBe(lib);
    expect(exportPilotRun(lib)).toBeNull();
  });

  it("joins once, records events in order, and stops", () => {
    let lib = enrolled();
    expect(startPilot(lib, T0, "run2")).toBe(lib);
    lib = appendPilotEvent(lib, "capture_selected", { batch: "b1", files: 3 }, at("2026-12-04T15:00:01.000Z"), "e1");
    lib = appendPilotEvent(lib, "capture_finished", { batch: "b1", added: 9 }, at("2026-12-04T15:00:09.000Z"), "e2");
    const ex = exportPilotRun(lib, T0)!;
    expect(ex.run).toBe("run1");
    expect(ex.events.map((e) => [e.name, e.seq])).toEqual([
      ["capture_selected", 1],
      ["capture_finished", 2],
    ]);
    expect(ex.truncated).toBe(false);
    const stopAt = at("2026-12-04T15:01:00.000Z");
    lib = stopPilot(lib, stopAt);
    expect(openRun(lib)).toBeNull();
    // A stopped run records nothing more but can still be downloaded.
    expect(appendPilotEvent(lib, "drill_started", {}, stopAt, "e3")).toBe(lib);
    expect(exportPilotRun(lib, stopAt)!.endedAt).toBe(stopAt.toISOString());
  });

  it("records the same event id once (a replayed change does not double count)", () => {
    const once = appendPilotEvent(enrolled(), "drill_finished", { qualifying: 2 }, T0, "s1:finish");
    expect(appendPilotEvent(once, "drill_finished", { qualifying: 2 }, T0, "s1:finish")).toBe(once);
  });

  it("ignores names the app does not record", () => {
    const lib = enrolled();
    expect(appendPilotEvent(lib, "my_answer_was", { count: 1 }, T0, "e1")).toBe(lib);
    expect(appendPilotEvent(lib, "run_stopped", {}, T0, "e2")).toBe(lib);
  });

  it("keeps only known fields with counts, flags and id-like values: never sentences, file names or nested data", () => {
    const lib = appendPilotEvent(
      enrolled(),
      "drill_started",
      {
        items: 3,
        sample: true,
        session: "abc123",
        kind: "binary search halves the list",
        file: "notes.pdf",
        files: "PrivateClass.pdf" as unknown as number,
        batch: "notes.pdf",
        verdict: "correct",
        seconds: Number.NaN,
        ideas: ["0123456789abcdef", "has space", "head(df)"],
        count: { a: 1 } as unknown as string,
      },
      T0,
      "e1",
    );
    expect(exportPilotRun(lib, T0)!.events[0].props).toEqual({ items: 3, sample: true, session: "abc123", verdict: "correct", ideas: ["0123456789abcdef"] });
  });

  it("a stale tab cannot reopen a stopped run, and its late events stay out of the download", () => {
    const base = appendPilotEvent(enrolled(), "drill_started", { items: 1 }, at("2026-12-04T15:00:01.000Z"), "e1");
    const stoppedA = stopPilot(base, at("2026-12-04T15:05:00.000Z"));
    const staleB = appendPilotEvent(base, "drill_finished", { answered: 1 }, at("2026-12-04T15:06:00.000Z"), "e2");
    let stored = applyDelta(base, diffLibrary(base, stoppedA)!);
    stored = applyDelta(stored, diffLibrary(base, staleB)!);
    expect(openRun(stored)).toBeNull();
    expect(exportPilotRun(stored, at("2026-12-04T16:00:00.000Z"))!.events.map((e) => e.name)).toEqual(["drill_started"]);
  });

  it("two tabs joining at once log to the same run, and Stop closes both", () => {
    const base = emptyLibrary();
    const a = startPilot(base, at("2026-12-04T15:00:00.000Z"), "runA");
    const b = startPilot(base, at("2026-12-04T15:00:01.000Z"), "runB");
    let stored = applyDelta(base, diffLibrary(base, a)!);
    stored = applyDelta(stored, diffLibrary(base, b)!);
    expect(openRun(stored)!.id).toBe("runA");
    // Both tabs log into runA; after Stop the download is runA's log, not the empty runB.
    const logged = appendPilotEvent(stored, "drill_started", { items: 1 }, at("2026-12-04T15:02:00.000Z"), "e1");
    const stopped = stopPilot(logged, at("2026-12-04T15:03:00.000Z"));
    expect(openRun(stopped)).toBeNull();
    const ex = exportPilotRun(stopped, at("2026-12-04T15:04:00.000Z"))!;
    expect(ex.run).toBe("runA");
    expect(ex.events).toHaveLength(1);
  });

  it("downloads the run that holds the log even when its last event predates the other run's start", () => {
    const base = emptyLibrary();
    const a = appendPilotEvent(startPilot(base, at("2026-12-04T15:00:00.000Z"), "runA"), "drill_started", { items: 1 }, at("2026-12-04T15:00:30.000Z"), "e1");
    const b = startPilot(base, at("2026-12-04T15:01:00.000Z"), "runB");
    let stored = applyDelta(base, diffLibrary(base, a)!);
    stored = applyDelta(stored, diffLibrary(base, b)!);
    const ex = exportPilotRun(stopPilot(stored, at("2026-12-04T15:02:00.000Z")), at("2026-12-04T15:03:00.000Z"))!;
    expect(ex.run).toBe("runA");
    expect(ex.events).toHaveLength(1);
  });

  it("a drill keeps the run it began in", () => {
    const lib = enrolled();
    expect(appendPilotEvent(lib, "drill_finished", {}, T0, "e1", "otherRun")).toBe(lib);
    expect(appendPilotEvent(lib, "drill_finished", {}, T0, "e1", "run1")).not.toBe(lib);
  });

  it("caps a run even when two tabs both add the last event, and stays stopped after old events age out", () => {
    let lib = enrolled();
    const pilot: NonNullable<Library["webStudy"]>["pilot"] = {};
    for (let i = 0; i < PILOT_CAP - 1; i++) pilot[`e${i}`] = { run: "run1", seq: i + 1, t: T0.toISOString(), day: "2026-12-04", name: "drill_started" };
    lib = { ...lib, webStudy: { ...lib.webStudy!, pilot } };
    const later = at("2026-12-04T16:00:00.000Z");
    const tabA = appendPilotEvent(lib, "drill_finished", {}, later, "a");
    const tabB = appendPilotEvent(lib, "drill_finished", {}, later, "b");
    let stored = applyDelta(lib, diffLibrary(lib, tabA)!);
    stored = applyDelta(stored, diffLibrary(lib, tabB)!);
    const ex = exportPilotRun(stored, later)!;
    expect(ex.events).toHaveLength(PILOT_CAP);
    expect(new Set(ex.events.map((e) => e.seq)).size).toBe(PILOT_CAP);
    expect(ex.truncated).toBe(true);
    expect(ex.warning).toMatch(/incomplete/);
    // The next event marks the run truncated; it stays truncated after the early events age out.
    const marked = appendPilotEvent(stored, "drill_started", {}, later, "c");
    expect(Object.keys(marked.webStudy!.pilot!)).toContain("run1:run_truncated");
    const monthLater = at("2027-01-10T12:00:00.000Z");
    expect(Object.values(appendPilotEvent(marked, "drill_started", {}, monthLater, "d").webStudy!.pilot!).some((e) => e.name === "drill_started" && e.t === monthLater.toISOString())).toBe(false);
    // Even with no event after the overflow, pruning the old events first records the truncation,
    // and the first event after that is not recorded either.
    const afterExpiry = appendPilotEvent(stored, "drill_started", {}, monthLater, "late");
    expect(afterExpiry.webStudy!.pilot!.late).toBeUndefined();
    expect(exportPilotRun(afterExpiry, monthLater)!.events).toEqual([]);
    const pruned = prunePilot(stored, monthLater);
    expect(Object.keys(pruned.webStudy!.pilot!)).toEqual(["run1:run_truncated"]);
    expect(appendPilotEvent(pruned, "drill_started", {}, monthLater, "e")).toBe(pruned);
    expect(exportPilotRun(pruned, monthLater)!.truncated).toBe(true);
  });

  it("drops events older than 30 days when recording", () => {
    let lib = appendPilotEvent(enrolled(), "drill_started", {}, at("2026-11-01T12:00:00.000Z"), "old");
    lib = appendPilotEvent(lib, "drill_finished", {}, T0, "new");
    expect(Object.keys(lib.webStudy!.pilot!)).toEqual(["new"]);
  });

  it("expired data is not downloadable months later, and an old stopped run is cleared", () => {
    let lib = appendPilotEvent(enrolled(), "drill_started", {}, T0, "e1");
    lib = recordActivity(lib, 2, T0, "s1");
    lib = stopPilot(lib, T0);
    const later = at("2027-02-10T12:00:00.000Z");
    const ex = exportPilotRun(lib, later)!;
    expect(ex.events).toEqual([]);
    expect(ex.studyDays).toEqual({});
    const pruned = prunePilot(lib, later);
    expect(pruned.webStudy!.pilotRuns).toEqual({});
    expect(pruned.webStudy!.pilot).toEqual({});
    expect(exportPilotRun(pruned, later)).toBeNull();
    expect(prunePilot(pruned, later)).toBe(pruned);
  });

  it("gives content stable opaque ids within a run and different ids in another run", () => {
    expect(opaqueId("run1", "p1:head(df)")).toBe(opaqueId("run1", "p1:head(df)"));
    expect(opaqueId("run1", "p1:head(df)")).not.toBe(opaqueId("run2", "p1:head(df)"));
    expect(opaqueId("run1", "p1:head(df)")).toMatch(/^[0-9a-f]{16}$/);
    const lib = appendPilotEvent(enrolled(), "shortlist_shown", (run) => ({ ideas: [opaqueId(run, "p1:head(df)")] }), T0, "e1");
    expect(exportPilotRun(lib, T0)!.events[0].props!.ideas).toEqual([opaqueId("run1", "p1:head(df)")]);
  });

  it("stays out of backups and survives a reload", () => {
    let lib = appendPilotEvent(enrolled(), "drill_started", { items: 1 }, T0, "e1");
    lib = recordActivity(lib, 2, T0, "s1");
    expect("webStudy" in exportLibrary(lib)).toBe(false);
    const again = normalizeLibrary(JSON.parse(JSON.stringify(lib)));
    expect(again.webStudy!.pilotRuns).toEqual(lib.webStudy!.pilotRuns);
    expect(again.webStudy!.pilot).toEqual(lib.webStudy!.pilot);
    expect(again.webStudy!.activity).toEqual(lib.webStudy!.activity);
  });

  it("drops malformed stored entries on load", () => {
    const raw = {
      ...emptyLibrary(),
      webStudy: {
        schema: 1,
        choices: { a: { d: "star", at: "t" }, b: { d: "maybe", at: "t" } },
        later: { p1: { at: "t" }, p2: {} },
        activity: { "2026-12-04|s1": 2, "2026-12-03|s2": -1, "2026-12-02|s3": "x", "not a date": 3 },
        pilotRuns: { r: { startedAt: "2026-12-04T15:00:00.000Z" }, s: { endedAt: "t" }, u: { startedAt: "2026-12-04 (private)" } },
        pilot: {
          e: { run: "r", seq: 1, t: "2026-12-04T15:00:00.000Z", day: "2026-12-04", name: "drill_started", props: { items: 2, answer: "the whole answer", file: "notes.pdf", files: "PrivateClass.pdf" } },
          f: { run: "r" },
          g: { run: "r", seq: 2, t: "2026-12-04T15:00:00.000Z", day: "2026-12-04", name: "my_answer" },
          h: { run: "r", seq: 3, t: "not a time", day: "2026-12-04", name: "drill_started" },
          i: { run: "r", seq: 4, t: "2026-12-04 (private text)", day: "2026-12-04", name: "drill_started" },
        },
      },
    };
    const w = normalizeLibrary(raw as unknown as Parameters<typeof normalizeLibrary>[0]).webStudy!;
    expect(Object.keys(w.choices!)).toEqual(["a"]);
    expect(Object.keys(w.later!)).toEqual(["p1"]);
    expect(w.activity).toEqual({ "2026-12-04|s1": 2 });
    expect(Object.keys(w.pilotRuns!)).toEqual(["r"]);
    expect(Object.keys(w.pilot!)).toEqual(["e"]);
    expect(w.pilot!.e.props).toEqual({ items: 2 });
  });
});

describe("study days (spec 23)", () => {
  it("counts days with qualifying answers in the last 7 local dates", () => {
    const now = new Date(2026, 11, 10, 12);
    let lib = emptyLibrary();
    for (const d of [10, 9, 7, 3]) lib = recordActivity(lib, 1, new Date(2026, 11, d, 9), `s${d}`);
    // Dec 3 is 7 days before Dec 10, outside a 7-date window that includes today.
    expect(studyDays(lib, now)).toBe(3);
    expect(recordActivity(lib, 0, now)).toBe(lib);
  });

  it("forgets days older than 60", () => {
    let lib = recordActivity(emptyLibrary(), 1, new Date(2026, 8, 1, 9), "s1");
    lib = recordActivity(lib, 1, new Date(2026, 11, 10, 9), "s2");
    expect(Object.keys(lib.webStudy!.activity!)).toEqual(["2026-12-10|s2"]);
  });

  it("two tabs finishing drills on the same day both count", () => {
    const base = emptyLibrary();
    const now = new Date(2026, 11, 10, 12);
    const a = recordActivity(base, 2, now, "sA");
    const b = recordActivity(base, 3, now, "sB");
    let stored = applyDelta(base, diffLibrary(base, a)!);
    stored = applyDelta(stored, diffLibrary(base, b)!);
    expect(dailyActivity(stored, now)).toEqual({ "2026-12-10": 5 });
  });
});

describe("keyed web maps across tabs (spec 23)", () => {
  it("merges entries two tabs add to the same map", () => {
    const base = emptyLibrary();
    const tabA = { ...base, webStudy: { schema: 1 as const, choices: { i1: { d: "star" as const, at: "t1" } } } };
    const tabB = { ...base, webStudy: { schema: 1 as const, choices: { i2: { d: "skip" as const, at: "t2" } }, later: { p9: { at: "t2" } } } };
    let stored = applyDelta(base, diffLibrary(base, tabA)!);
    stored = applyDelta(stored, diffLibrary(base, tabB)!);
    expect(Object.keys(stored.webStudy!.choices!).sort()).toEqual(["i1", "i2"]);
    expect(Object.keys(stored.webStudy!.later!)).toEqual(["p9"]);
  });

  it("removes only the entry that was removed (Undo, Restore)", () => {
    const base = { ...emptyLibrary(), webStudy: { schema: 1 as const, later: { p1: { at: "t" }, p2: { at: "t" } } } };
    const restored = { ...base, webStudy: { ...base.webStudy, later: { p2: base.webStudy.later.p2 } } };
    const d = diffLibrary(base, restored)!;
    expect(d.web!.later).toEqual({ upsert: {}, remove: ["p1"] });
    const stored = { ...base, webStudy: { ...base.webStudy, later: { ...base.webStudy.later, p3: { at: "t" } } } };
    expect(Object.keys(applyDelta(stored, d).webStudy!.later!).sort()).toEqual(["p2", "p3"]);
  });

  it("leaves imports and the reset id alone", () => {
    const base: Library = { ...emptyLibrary(), webStudy: { schema: 1, resetId: "r1", imports: { h: { pageIds: ["x"], at: "t" } } } };
    const next = recordActivity(base, 1, T0, "s1");
    const d = diffLibrary(base, next)!;
    expect(d.imports).toBeUndefined();
    expect(Object.keys(d.web!)).toEqual(["activity"]);
    const stored = applyDelta(base, d);
    expect(stored.webStudy!.resetId).toBe("r1");
    expect(stored.webStudy!.imports).toEqual(base.webStudy!.imports);
  });

  it("restricts a replayed change to the entries a failed write touched", () => {
    const base = emptyLibrary();
    const a = { ...base, webStudy: { schema: 1 as const, choices: { i1: { d: "star" as const, at: "t" }, i2: { d: "skip" as const, at: "t" } } } };
    const failed = { ...base, webStudy: { schema: 1 as const, choices: { i1: { d: "skip" as const, at: "t0" } } } };
    const t = touchedBy([diffLibrary(base, failed)!]);
    const r = restrictDelta(diffLibrary(base, a)!, t)!;
    expect(Object.keys(r.web!.choices!.upsert)).toEqual(["i1"]);
    expect(r.web!.choices!.remove).toEqual([]);
  });
});
