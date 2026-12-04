import { describe, expect, it } from "vitest";
import { applyDelta, diffLibrary, restrictDelta, touchedBy } from "./delta";
import { emptyLibrary, exportLibrary, normalizeLibrary } from "./library";
import {
  appendPilotEvent,
  exportPilotRun,
  latestBatch,
  opaqueId,
  openRun,
  PILOT_CAP,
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
    lib = stopPilot(lib, T0);
    expect(openRun(lib)).toBeNull();
    // A stopped run records nothing more but can still be downloaded.
    expect(appendPilotEvent(lib, "drill_started", {}, T0, "e3")).toBe(lib);
    expect(exportPilotRun(lib)!.endedAt).toBe(T0.toISOString());
  });

  it("records the same event id once (a replayed change does not double count)", () => {
    const once = appendPilotEvent(enrolled(), "drill_finished", { qualifying: 2 }, T0, "s1:finish");
    expect(appendPilotEvent(once, "drill_finished", { qualifying: 2 }, T0, "s1:finish")).toBe(once);
  });

  it("keeps only counts, flags and id-like strings: never sentences, file names with spaces or nested data", () => {
    const lib = appendPilotEvent(
      enrolled(),
      "x",
      {
        n: 3,
        ok: true,
        id: "abc:123",
        sentence: "binary search halves the list",
        file: "My Notes.pdf",
        bad: Number.NaN,
        ids: ["a1", "has space", "b2"],
        nested: { a: 1 } as unknown as string,
      },
      T0,
      "e1",
    );
    expect(exportPilotRun(lib)!.events[0].props).toEqual({ n: 3, ok: true, id: "abc:123", ids: ["a1", "b2"] });
  });

  it("stops at the cap and says the run is incomplete", () => {
    let lib = enrolled();
    const pilot: NonNullable<Library["webStudy"]>["pilot"] = {};
    for (let i = 0; i < PILOT_CAP; i++) pilot[`e${i}`] = { run: "run1", seq: i + 1, t: T0.toISOString(), day: "2026-12-04", name: "x" };
    lib = { ...lib, webStudy: { ...lib.webStudy!, pilot } };
    const full = appendPilotEvent(lib, "x", {}, T0, "over");
    expect(Object.keys(full.webStudy!.pilot!)).toHaveLength(PILOT_CAP);
    const ex = exportPilotRun(full)!;
    expect(ex.truncated).toBe(true);
    expect(ex.warning).toMatch(/incomplete/);
  });

  it("drops events older than 30 days when recording", () => {
    let lib = appendPilotEvent(enrolled(), "old", {}, at("2026-11-01T12:00:00.000Z"), "old");
    lib = appendPilotEvent(lib, "new", {}, T0, "new");
    expect(Object.keys(lib.webStudy!.pilot!)).toEqual(["new"]);
  });

  it("gives content stable opaque ids within a run and different ids in another run", () => {
    expect(opaqueId("run1", "p1:head(df)")).toBe(opaqueId("run1", "p1:head(df)"));
    expect(opaqueId("run1", "p1:head(df)")).not.toBe(opaqueId("run2", "p1:head(df)"));
    expect(opaqueId("run1", "p1:head(df)")).toMatch(/^[0-9a-f]{16}$/);
    const lib = appendPilotEvent(enrolled(), "shortlist_shown", (run) => ({ ideas: [opaqueId(run, "p1:head(df)")] }), T0, "e1");
    expect(exportPilotRun(lib)!.events[0].props!.ideas).toEqual([opaqueId("run1", "p1:head(df)")]);
  });

  it("links a shortlist to the latest selected batch", () => {
    let lib = appendPilotEvent(enrolled(), "capture_selected", { batch: "b1" }, at("2026-12-04T15:00:00.000Z"), "e1");
    lib = appendPilotEvent(lib, "capture_selected", { batch: "b2" }, at("2026-12-04T16:00:00.000Z"), "e2");
    expect(latestBatch(lib)).toBe("b2");
  });

  it("stays out of backups and survives a reload", () => {
    let lib = appendPilotEvent(enrolled(), "x", { n: 1 }, T0, "e1");
    lib = recordActivity(lib, 2, T0);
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
        activity: { "2026-12-04": 2, "2026-12-03": -1, "2026-12-02": "x" },
        pilotRuns: { r: { startedAt: "t" }, s: { endedAt: "t" } },
        pilot: { e: { run: "r", seq: 1, t: "t", day: "d", name: "n" }, f: { run: "r" } },
      },
    };
    const w = normalizeLibrary(raw as unknown as Parameters<typeof normalizeLibrary>[0]).webStudy!;
    expect(Object.keys(w.choices!)).toEqual(["a"]);
    expect(Object.keys(w.later!)).toEqual(["p1"]);
    expect(w.activity).toEqual({ "2026-12-04": 2 });
    expect(Object.keys(w.pilotRuns!)).toEqual(["r"]);
    expect(Object.keys(w.pilot!)).toEqual(["e"]);
  });
});

describe("study days (spec 23)", () => {
  it("counts days with qualifying answers in the last 7 local dates", () => {
    const now = new Date(2026, 11, 10, 12);
    let lib = emptyLibrary();
    for (const d of [10, 9, 7, 3]) lib = recordActivity(lib, 1, new Date(2026, 11, d, 9));
    // Dec 3 is 7 days before Dec 10, outside a 7-date window that includes today.
    expect(studyDays(lib, now)).toBe(3);
    expect(recordActivity(lib, 0, now)).toBe(lib);
  });

  it("forgets days older than 60", () => {
    let lib = recordActivity(emptyLibrary(), 1, new Date(2026, 8, 1, 9));
    lib = recordActivity(lib, 1, new Date(2026, 11, 10, 9));
    expect(Object.keys(lib.webStudy!.activity!)).toEqual(["2026-12-10"]);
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
    const next = recordActivity(base, 1, T0);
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
