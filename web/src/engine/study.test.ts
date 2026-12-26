import { readFileSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { mergeCopy } from "./backup";
import { normalizeLibrary, type RawLibrary } from "./library";
import { INTERVAL_MAX, review } from "./srs";
import { applyStudyRow, applyStudyRows, coveredPoints, isWritten, parseStudyCursor, recallGrade, recalledThemes, settleWritten, takeStudyRows, rowBase, shownLinks, stepFor, waitingPages, writtenDrill, type LessonsBody, type QuestionDraft, type StudyRow } from "./study";
import { lessonsProblems, linksProblems, moreBodyProblems, questionProblems } from "./study-quality";
import type { Grade, Library, Srs } from "./types";
import { localDay } from "./util";

// The same file the iPhone's tests read (OpenStudyTests/StudyRowsTests.swift): both platforms must agree.
const FILE = resolve(__dirname, "../../../shared/fixtures/study-cases.json");
type Fixture = {
  now: string;
  before: RawLibrary;
  rows: StudyRow[];
  blank: { projectId: string; text: string; themes?: string[] }[];
  covered: { question: string; points: string[]; text: string; covered?: boolean[] }[];
  after?: unknown;
  /** Answers given one after another, and the schedule they lead to. */
  schedule: { srs: Srs; grades: Grade[]; after?: unknown }[];
  /** Two devices that both changed the same library, and what a merge keeps. */
  merge: { local: RawLibrary; copy: RawLibrary; after?: unknown };
};
const fx = JSON.parse(readFileSync(FILE, "utf8")) as Fixture;
const now = new Date(fx.now);
const before = normalizeLibrary(fx.before, now);
const after = applyStudyRows(before, fx.rows, now);

/** What both platforms compare: every lesson and card that is left, in order, with what matters. A review is due at midnight where the learner is, so only its day is the same everywhere. */
export function summary(lib: Library) {
  return {
    projects: lib.projects.map((p) => ({ id: p.id, written: p.written ?? [], about: !!p.about, focusAsked: !!p.focusAsked })),
    lessons: [...lib.lessons]
      .sort((a, b) => (a.projectId < b.projectId ? -1 : a.projectId > b.projectId ? 1 : a.order - b.order))
      .map((l) => ({ id: l.id, title: l.title, order: l.order, by: l.by ?? "", pages: l.pageIds ?? [], more: (l.more ?? []).map((m) => m.id), links: (l.links ?? []).map((k) => `${k.id}>${k.lessonId}`) })),
    cards: [...lib.cards]
      .sort((a, b) => (a.id < b.id ? -1 : 1))
      .map((c) => ({ id: c.id, lessonId: c.lessonId, form: c.form ?? "", wrong: c.distractors?.length ?? 0, points: c.points?.length ?? 0, linkId: c.linkId ?? "", state: c.srs.state, reps: c.srs.reps, due: c.srs.state === "review" ? localDay(new Date(c.srs.due)) : c.srs.due })),
    drills: lib.lessons.filter((l) => l.by).map((l) => ({ id: l.id, steps: writtenDrill(l, lib.cards, now).map((s) => `${s.kind}:${s.kind === "teach" ? s.lessonId : s.cardId}`) })),
  };
}

/** The schedule after answers given one after another. */
const answered = (c: Fixture["schedule"][number]) => {
  const { due: _due, ease, ...s } = c.grades.reduce((x, g) => review(x, g, now), c.srs);
  void _due;
  return { ...s, ease: Math.round(ease * 100) / 100 };
};
/** What a merge of two devices kept, as both platforms compare it. */
const kept = (lib: Library) => ({
  projects: lib.projects.map((p) => ({ id: p.id, written: p.written ?? [], about: p.about?.text ?? "", focusAsked: !!p.focusAsked })),
  lessons: lib.lessons.map((l) => ({ id: l.id, idea: l.idea ?? "", teach: l.teach ?? "", pages: l.pageIds ?? [], more: (l.more ?? []).map((m) => m.id), links: (l.links ?? []).map((k) => k.id) })),
  cards: lib.cards.map((c) => ({ id: c.id, state: c.srs.state, reps: c.srs.reps, lapses: c.srs.lapses, answered: c.answered ?? "", bad: !!c.bad })),
});
const here = normalizeLibrary(fx.merge.local, now);
const there = normalizeLibrary(fx.merge.copy, now);

describe("rows from a writer (spec 54)", () => {
  it("give the result both platforms pin", () => {
    if (process.env.WRITE_FIXTURES)
      writeFileSync(
        FILE,
        `${JSON.stringify(
          {
            ...fx,
            blank: fx.blank.map((b) => ({ ...b, themes: recalledThemes(after, b.projectId, b.text) })),
            covered: fx.covered.map((c) => ({ ...c, covered: coveredPoints(c.text, c.points, c.question) })),
            after: summary(after),
            schedule: fx.schedule.map((c) => ({ ...c, after: answered(c) })),
            merge: { ...fx.merge, after: kept(mergeCopy(here, there).lib) },
          },
          null,
          1,
        )}\n`,
      );
    else expect(summary(after)).toEqual(fx.after);
  });

  it("replace what the app's rules built from those pages, and nothing the learner finished", () => {
    const ids = after.lessons.filter((l) => l.projectId === "liberty").sort((a, b) => a.order - b.order).map((l) => l.id);
    expect(ids).toEqual(["st111111112222-0", "lQuotes", "st111111112222-1", "lDone"]);
    expect(after.cards.some((c) => c.id === "c1" || c.id === "c2" || c.id === "c4")).toBe(false);
    // A finished topic, its schedule and the quote stay.
    expect(after.cards.find((c) => c.id === "c3")?.srs.reps).toBe(2);
    expect(after.cards.some((c) => c.id === "cq")).toBe(true);
  });

  it("keep a class's definitions and move a picture to the theme that covers its page", () => {
    expect(after.cards.find((c) => c.id === "c5")?.lessonId).toBe("eOld");
    expect(after.cards.find((c) => c.id === "c6")?.lessonId).toBe("stbbbbbbbb2222-0");
    expect(after.cards.some((c) => c.id === "c7")).toBe(false);
  });

  it("take over from the device's own model without losing an answer", () => {
    expect(after.lessons.some((l) => l.by === "device")).toBe(false);
    const c = after.cards.find((x) => x.id === "st777777772222-0-0")!;
    expect([c.lessonId, c.srs.reps]).toEqual(["stbbbbbbbb2222-0", 1]);
  });

  it("keep the questions an assistant added to a topic that gives way, with their schedule", () => {
    const row = (id: string, created_at: string, kind: string, body: object) => ({ id, created_at, kind, body }) as unknown as StudyRow;
    const ask = (question: string, more = {}) => ({ form: "recall", question, answer: "Nobody can judge a reason they never heard.", ...more });
    // As add_more sends them, without a page, and with one.
    const added = applyStudyRow(before, row("adadadad0001", "2026-12-25T10:00:00.000Z", "more", { lessonId: "lOld", items: [], questions: [ask("Why does Mill want to hear the other side?"), ask("What does a judge need?", { pageId: "lp1" })] }), now);
    const ids = added.cards.filter((c) => c.by === "assistant").map((c) => c.id);
    const answeredOnce = applyStudyRow(added, row("anananan0001", "2026-12-25T11:00:00.000Z", "answer", { cardId: ids[0], grade: "good" }), now);
    const whole = fx.rows.find((r) => r.kind === "lessons" && r.body.setId === "liberty")!;
    const next = applyStudyRow(answeredOnce, whole, now);
    const kept = ids.map((id) => next.cards.find((c) => c.id === id)!);
    expect(kept.map((c) => [c.srs.reps, next.lessons.find((l) => l.id === c.lessonId)?.by])).toEqual([[1, "assistant"], [0, "assistant"]]);
    expect(next.lessons.some((l) => l.id === "lOld")).toBe(false);
    expect(settleWritten(next)).toBe(next);
    // While its topic keeps something from a page nobody has read, the question stays on it.
    const other = before.cards.find((c) => c.lessonId === "lOld")!;
    const partly = applyStudyRow({ ...answeredOnce, pages: [...answeredOnce.pages, { ...answeredOnce.pages.find((p) => p.projectId === "liberty")!, id: "lp-new" }], cards: [...answeredOnce.cards, { ...other, id: "c-new", pageId: "lp-new" }] }, whole, now);
    expect(partly.cards.filter((c) => c.lessonId === "lOld").map((c) => c.id).sort()).toEqual([ids[0], "c-new"].sort());
  });

  it("let go of a theme a merge brings back once all its questions have moved, and keep what was looked up on it", () => {
    const device = fx.rows.find((r) => r.kind === "lessons" && r.by === "device")!;
    const id = `${rowBase(device.id)}-0`;
    const upTo = (n: number) => applyStudyRows(before, fx.rows.slice(0, n), now);
    const last = fx.rows.findIndex((r) => r.kind === "lessons" && r.by !== "device" && r.body.setId === "econ");
    const [there, here] = [upTo(last), upTo(last + 1)];
    // Its answered question and its picture.
    expect([there, here].map((l) => l.cards.filter((c) => c.lessonId === id).length)).toEqual([2, 0]);
    const own = { id: "lk-own", title: "Elasticity", text: "How strongly buyers react.", url: "https://en.wikipedia.org/wiki/Elasticity", source: "Wikipedia", at: "2026-12-26T12:00:00.000Z" };
    // The other device also has a question an assistant added to it that has not come here yet.
    const more = applyStudyRow(there, { id: "adadadad0002", created_at: "2026-12-25T10:00:00.000Z", kind: "more", body: { lessonId: id, items: [], questions: [{ form: "recall", question: "Who feels a tax on what they must buy?", answer: "The buyers, since they cannot do without it." }] } } as unknown as StudyRow, now);
    const merged = settleWritten(mergeCopy(here, { ...more, lessons: more.lessons.map((l) => (l.id === id ? { ...l, more: [own] } : l)) }).lib);
    expect(merged.lessons.some((l) => l.id === id)).toBe(false);
    const added = merged.cards.find((c) => c.id.startsWith(rowBase("adadadad0002")))!;
    expect(merged.lessons.find((l) => l.id === added.lessonId)?.by).toBe("assistant");
    expect(merged.lessons.filter((l) => l.more?.some((m) => m.id === "lk-own")).map((l) => l.by)).toEqual(["assistant"]);
    expect(settleWritten(merged)).toBe(merged);
  });

  it("keep what the learner looked up on a theme that gives way", () => {
    const device = fx.rows.find((r) => r.kind === "lessons" && r.by === "device")!;
    const assistant = fx.rows.find((r) => r.kind === "lessons" && r.by !== "device" && (r.body as LessonsBody).setId === "econ")!;
    const own = { id: "lk-own", title: "Elasticity", text: "How strongly buyers react.", url: "https://en.wikipedia.org/wiki/Elasticity", source: "Wikipedia", at: "2026-12-21T12:00:00.000Z" };
    const started = applyStudyRow(before, device, now);
    const old = started.lessons.find((l) => l.by === "device")!;
    const looked = { ...started, lessons: started.lessons.map((l) => (l === old ? { ...l, more: [own] } : l)) };
    const next = applyStudyRow(looked, assistant, now);
    expect(next.lessons.some((l) => l.by === "device")).toBe(false);
    const has = (lib: Library) => lib.lessons.filter((l) => l.more?.some((m) => m.id === "lk-own")).map((l) => l.id);
    expect(has(next)).toEqual([next.lessons.find((l) => l.by === "assistant" && l.pageIds?.includes(old.pageIds![0]))!.id]);
    // Also when a merge with another device brings the old theme back, and only once.
    const back = { ...next, lessons: [...next.lessons.map(({ more: _more, ...l }) => (void _more, l)), looked.lessons.find((l) => l.id === old.id)!], cards: [...next.cards, ...looked.cards.filter((c) => c.lessonId === old.id && !next.cards.some((x) => x.id === c.id))] };
    const settled = settleWritten(back);
    expect(has(settled)).toEqual(has(next));
    expect(settleWritten(settled)).toBe(settled);
  });

  it("keep what the device's model wrote in place of the app's rules when another device brings those back", () => {
    const liberty = { id: "dvliberty0001", kind: "lessons", by: "device", created_at: "2026-12-26T09:00:00.000Z", body: { setId: "liberty", pageIds: ["lp1"], themes: [{ title: "Silenced Opinions", idea: "Silencing an opinion robs everyone.", teach: "", pageIds: ["lp1"], questions: [{ form: "recall", question: "What does silencing an opinion do?", answer: "It robs everyone, also those who disagree.", pageId: "lp1" }] }] } } as unknown as StudyRow;
    const phone = applyStudyRow(before, liberty, now);
    const gone = before.cards.filter((c) => c.pageId === "lp1" && !phone.cards.some((x) => x.id === c.id)).map((c) => c.id);
    expect(gone).toContain("c1");
    const merged = settleWritten(mergeCopy(phone, before).lib);
    expect(merged.cards.some((c) => gone.includes(c.id))).toBe(false);
    // What the rules built from the other pages stays.
    expect(merged.cards.filter((c) => c.pageId !== "lp1").map((c) => c.id).sort()).toEqual(phone.cards.filter((c) => c.pageId !== "lp1").map((c) => c.id).sort());
    expect(settleWritten(merged)).toBe(merged);
  });

  it("keep one looked-up item for each address, eight at most, from the start", () => {
    const item = (i: number) => ({ title: `Item ${i}`, text: "Looked up.", url: `https://example.org/${i}`, source: "Wikipedia" });
    const row = fx.rows[0] as Extract<StudyRow, { kind: "lessons" }>;
    const withMore = (more: ReturnType<typeof item>[]) => applyStudyRow(before, { ...row, body: { ...row.body, themes: [{ ...row.body.themes[0], more }] } }, now).lessons.find((l) => l.id === "st111111112222-0")!.more!;
    expect(withMore([item(1), item(2), item(1)]).map((m) => m.url)).toEqual(["https://example.org/2", "https://example.org/1"]);
    expect(withMore(Array.from({ length: 12 }, (_, i) => item(i)))).toHaveLength(8);
  });

  it.skipIf(!!process.env.WRITE_FIXTURES)("mark the themes a free answer brings back", () => {
    for (const b of fx.blank) expect(recalledThemes(after, b.projectId, b.text)).toEqual(b.themes);
    expect(fx.blank.map((b) => b.themes!.length)).toEqual([0, 1, 2, 1, 0]);
    for (const c of fx.covered) expect(coveredPoints(c.text, c.points, c.question)).toEqual(c.covered);
    expect(fx.covered.map((c) => c.covered!.map(Number).join(""))).toEqual(["110", "000", "101", "000", "11", "01", "1", "0", "1"]);
  });

  it("apply once, in any order a device reads them again", () => {
    expect(applyStudyRows(after, fx.rows, now)).toBe(after);
    // One row at a time, as an app that reads often does.
    expect(summary(fx.rows.reduce((l, r) => applyStudyRow(l, r, now), before))).toEqual(summary(after));
  });

  it("add questions sent without anything looked up once too", () => {
    const theme = after.lessons.find((l) => l.by === "assistant")!;
    const question = { form: "why", question: "Why does a silenced opinion cost everyone something?", answer: "It may be true", wrong: ["It is old", "It is rare", "It is long"], why: "Nobody can weigh what nobody hears." };
    const row = { id: "77777777-7777-4777-8777-777777777777", kind: "more", created_at: "2026-12-26T11:00:00.000000+00:00", body: { lessonId: theme.id, items: [], questions: [question] } } as unknown as StudyRow;
    const once = applyStudyRow(after, row, now);
    expect(once.cards).toHaveLength(after.cards.length + 1);
    expect(applyStudyRow(once, row, now)).toBe(once);
  });

  it("puts what a device's model writes one theme at a time in the order it was written", () => {
    const theme = (id: string, title: string, minute: number): StudyRow => ({
      id, kind: "lessons", by: "device", created_at: `2026-12-26T10:0${minute}:00.000000+00:00`,
      body: { setId: "econ", pageIds: ["ep1"], themes: [{ title, idea: `${title} is an idea.`, teach: "It is explained here.", questions: [{ form: "recall", question: `Why does ${title} matter?`, answer: "Because it changes what follows from it." }] }] },
    } as StudyRow);
    const lib = applyStudyRows(before, [theme("dvone0000000", "First", 1), theme("dvtwo0000000", "Second", 2), theme("dvthree00000", "Third", 3)], now);
    const own = lib.lessons.filter((l) => l.projectId === "econ" && l.by === "device").sort((a, b) => a.order - b.order);
    expect(own.map((l) => l.title)).toEqual(["First", "Second", "Third"]);
  });

  it("connect themes of two sets only, seen from both sides", () => {
    const links = shownLinks(after);
    expect(links).toHaveLength(1);
    expect(shownLinks(after, "st222222222222-0")[0].to.id).toBe("st111111112222-0");
    expect(after.cards.find((c) => c.linkId)?.form).toBe("connect");
  });

  it("count an answer given in a chat once, at the time it was given", () => {
    const c = after.cards.find((x) => x.id === "st111111112222-0-0")!;
    expect(c.srs.reps).toBe(1);
    expect(c.srs.due > "2026-12-21").toBe(true);
    expect(applyStudyRow(after, fx.rows[4], now)).toBe(after);
  });

  it("go by when an answer was given, down to what the database keeps and a device rounds away", () => {
    const answer = (created_at: string, grade: Grade): StudyRow => ({ id: "same-ms", kind: "answer", created_at, body: { cardId: "st111111112222-0-0", grade } });
    const said = { ...after, cards: after.cards.map((c) => (c.id === "st111111112222-0-0" ? { ...c, answered: "2026-12-26T09:00:00.123Z" } : c)) };
    const later = applyStudyRow(said, answer("2026-12-26T09:00:00.123400+00:00", "again"), now);
    expect(later.cards.find((c) => c.id === "st111111112222-0-0")!.srs.state).toBe("learning");
    // The very same moment, and one before it.
    for (const at of ["2026-12-26T09:00:00.123+00:00", "2026-12-26T09:00:00.1229+00:00"]) expect(applyStudyRow(said, answer(at, "again"), now)).toBe(said);
  });

  it("leave only unread pages waiting", () => {
    expect(waitingPages(before, "liberty")).toEqual(["lp1", "lp2", "lp3"]);
    expect(waitingPages(after, "liberty")).toEqual([]);
    // The device's own model is a start, not the finished lessons.
    expect(waitingPages(applyStudyRows(before, fx.rows.filter((r) => r.kind === "lessons" && r.by === "device"), now), "econ")).toEqual(["ep1"]);
  });

  it("names a row's records from the row", () => {
    expect(rowBase("11111111-2222-4333-8444-555555555555")).toBe("st111111112222");
  });
});

describe("reading the account's rows on a device", () => {
  const lessons = fx.rows[0];
  const without = { ...before, projects: before.projects.filter((p) => p.id !== "liberty") };
  it("keeps a row whose set has not synced here yet, and takes it once the set arrives", () => {
    const first = takeStudyRows(without, [lessons], null, now);
    expect(first.lib).toBe(without);
    expect(first.cursor).toEqual({ at: lessons.created_at, ids: [lessons.id], waiting: [{ id: lessons.id, since: now.toISOString() }] });
    const again = takeStudyRows(before, [lessons], first.cursor, now);
    expect(again.lib.lessons.some((l) => l.id === "st111111112222-0")).toBe(true);
    expect(again.cursor).toEqual({ at: lessons.created_at, ids: [lessons.id] });
  });
  it("shows lessons whose pages have not synced here yet, and gives them their pages once those arrive", () => {
    const bare = { ...before, pages: before.pages.filter((p) => p.id !== "lp1") };
    const early = takeStudyRows(bare, [lessons], null, now);
    const whole = takeStudyRows(before, [lessons], null, now);
    expect(early.lib.lessons.some((l) => l.id === "st111111112222-0")).toBe(true);
    expect(early.cursor?.waiting).toEqual([{ id: lessons.id, since: now.toISOString() }]);
    expect(early.lib.cards.some((c) => c.pageId === "lp1" && c.by)).toBe(false);
    const arrived = { ...early.lib, pages: before.pages };
    const mended = takeStudyRows(arrived, [lessons], early.cursor, now);
    expect(mended.cursor?.waiting).toBeUndefined();
    const own = (lib: Library) => ({ lessons: lib.lessons.filter((l) => l.by).map((l) => [l.id, [...(l.pageIds ?? [])].sort(), l.quote?.pageId]), cards: lib.cards.filter((c) => c.by).map((c) => [c.id, c.pageId]) });
    expect(own(mended.lib)).toEqual(own(whole.lib));
    expect(mended.lib.events).toBe(early.lib.events);
    expect(takeStudyRows(mended.lib, [lessons], null, now).lib).toBe(mended.lib);
  });
  it("stops waiting for a set that was deleted", () => {
    const first = takeStudyRows(without, [lessons], null, now);
    const later = takeStudyRows(without, [lessons], first.cursor, new Date(now.getTime() + 15 * 86_400_000));
    expect(later.cursor).toEqual({ at: lessons.created_at, ids: [lessons.id] });
  });
  it("lets go of old lessons a merge with another device brings back", () => {
    const old = before.lessons.find((l) => l.id === "lOld")!;
    const merged = { ...after, lessons: [...after.lessons, old], cards: [...after.cards, ...before.cards.filter((c) => c.lessonId === old.id)] };
    const settled = takeStudyRows(merged, [], null, now).lib;
    expect(summary(settled)).toEqual(summary(after));
    expect(settleWritten(after)).toBe(after);
  });
  it("reads every row again when its cursor is lost, with the same result", () => {
    const once = takeStudyRows(before, fx.rows, null, now);
    expect(takeStudyRows(once.lib, fx.rows, null, now).lib).toBe(once.lib);
    expect(parseStudyCursor(JSON.stringify(once.cursor))).toEqual(once.cursor);
    expect([parseStudyCursor("{"), parseStudyCursor(null), parseStudyCursor('{"at":1}')]).toEqual([null, null, null]);
  });
});

describe("a row that has to wait", () => {
  // The last row adds questions to a theme the first one makes.
  const adds = fx.rows.find((r) => r.kind === "lessons" && r.body.themes.some((t) => t.addTo))!;
  const target = (adds.body as LessonsBody).themes.find((t) => t.addTo)!.addTo!;

  it("waits for the theme it adds to, and is not made into a theme of its own", () => {
    expect(before.lessons.some((l) => l.id === target)).toBe(false);
    for (const row of [adds, { ...adds, body: { ...adds.body, themes: (adds.body as LessonsBody).themes.map((t) => ({ ...t, title: "A title", idea: "An idea.", teach: "A text." })) } } as StudyRow]) {
      const first = takeStudyRows(before, [row], null, now);
      expect(first.lib).toBe(before);
      expect(first.cursor?.waiting).toEqual([{ id: row.id, since: now.toISOString() }]);
      const later = takeStudyRows(first.lib, [fx.rows[0], row], first.cursor, now);
      expect(later.cursor?.waiting).toBeUndefined();
      expect(later.lib.cards.filter((c) => c.id.startsWith(`${rowBase(row.id)}-`)).every((c) => c.lessonId === target)).toBe(true);
      expect(later.lib.cards.some((c) => c.id.startsWith(`${rowBase(row.id)}-`))).toBe(true);
    }
  });

  it("waits as a whole when it also brings themes of its own", () => {
    const fresh = (fx.rows[0].body as LessonsBody).themes[1];
    const mixed = { ...adds, body: { ...adds.body, themes: [{ ...fresh, title: "A theme of its own" }, ...(adds.body as LessonsBody).themes] } } as StudyRow;
    const first = takeStudyRows(before, [mixed], null, now);
    expect(first.lib).toBe(before);
    expect(first.cursor?.waiting).toHaveLength(1);
    const later = takeStudyRows(first.lib, [fx.rows[0], mixed], first.cursor, now);
    expect(later.lib.lessons.some((l) => l.title === "A theme of its own")).toBe(true);
  });

  it("is never pushed out by others that wait too", () => {
    const rows = Array.from({ length: 120 }, (_, i): StudyRow => ({ id: `wait-${i}`, kind: "answer", created_at: `2026-12-21T10:00:00.${String(i).padStart(6, "0")}+00:00`, body: { cardId: `not-here-${i}`, grade: "good" } }));
    const { cursor } = takeStudyRows(before, rows, null, now);
    expect(cursor?.waiting?.map((w) => w.id)).toEqual(rows.map((r) => r.id));
    expect(parseStudyCursor(JSON.stringify(cursor))).toEqual(cursor);
  });
});

describe("two devices that both changed the library", () => {
  it.skipIf(!!process.env.WRITE_FIXTURES)("keep the result both platforms pin", () => {
    expect(kept(mergeCopy(here, there).lib)).toEqual(fx.merge.after);
  });

  it("keep the newest answer with its whole schedule, a miss too", () => {
    const { lib } = mergeCopy(here, there);
    const c = (id: string) => lib.cards.find((x) => x.id === id)!;
    expect([c("missed-here").srs.state, c("missed-here").srs.lapses, c("missed-here").answered]).toEqual(["learning", 1, "2026-12-22T09:00:00.000Z"]);
    expect([c("missed-there").srs.state, c("missed-there").srs.reps]).toEqual(["learning", 0]);
    // With no time to go by, or the same one, the schedule with more reviews.
    expect([c("uncounted").srs.reps, c("same-answer").srs.reps]).toEqual([4, 3]);
    expect(c("turned-down").bad).toBe(true);
  });

  it("keep the pages an assistant read, what it said about the set, and its newest text", () => {
    const { lib } = mergeCopy(here, there);
    expect(lib.projects.map((p) => [p.written, p.about?.text])).toEqual([[["a", "b"], "The newer line."], [["c"], "Only there."]]);
    expect(lib.lessons.find((l) => l.id === "t3")).toMatchObject({ idea: "The second claim.", summary: "The second claim.", teach: "The second text.", pageIds: ["a", "b"] });
  });

  it("keep the eight items looked up last, one for each address", () => {
    const { lib } = mergeCopy(here, there);
    expect(lib.lessons.find((l) => l.id === "t1")!.more!.map((m) => m.id)).toEqual([2, 3, 4, 5, 6, 7, 8, 9].map((n) => `lk-${n}`));
    expect(lib.lessons.find((l) => l.id === "t2")!.more!.map((m) => m.id)).toEqual(["o2", "n1"]);
  });

  it("come to the same whichever of them merges", () => {
    const sorted = (lib: Library) => {
      const k = kept(lib);
      return { ...k, projects: k.projects.map((p) => ({ ...p, written: [...p.written].sort() })), lessons: k.lessons.map((l) => ({ ...l, pages: [...l.pages].sort(), links: [...l.links].sort() })) };
    };
    expect(sorted(mergeCopy(there, here).lib)).toEqual(sorted(mergeCopy(here, there).lib));
    const once = mergeCopy(here, there).lib;
    expect(kept(mergeCopy(once, there).lib)).toEqual(kept(once));
  });

  it("get back what a row said about its set when the lessons came in with a merge", () => {
    // The other device's lessons are here, but not which pages were read or what the set is about.
    const bare = { ...after, projects: after.projects.map(({ written: _written, about: _about, ...p }) => (void _written, void _about, p)) };
    const again = applyStudyRows(bare, fx.rows, now);
    expect(summary(again)).toEqual(summary(after));
    expect(waitingPages(again, "liberty")).toEqual([]);
    expect(again.events).toBe(bare.events);
    expect(applyStudyRows(again, fx.rows, now)).toBe(again);
  });

  it("get back the pages and the text a row added to a theme", () => {
    const adds = fx.rows.find((r) => r.kind === "lessons" && r.body.themes.some((t) => t.addTo))!;
    const into = (adds.body as LessonsBody).themes.find((t) => t.addTo)!.addTo!;
    const row = { ...adds, body: { ...adds.body, themes: [{ ...(adds.body as LessonsBody).themes[0], idea: "A better claim about it.", teach: "A better text about it.", pageIds: ["lp3"] }] } } as StudyRow;
    const start = applyStudyRows(before, fx.rows.slice(0, 1), now);
    const whole = applyStudyRow(start, row, now);
    expect(whole.lessons.find((l) => l.id === into)).toMatchObject({ idea: "A better claim about it.", summary: "A better claim about it.", teach: "A better text about it." });
    // A merge brought the row's questions in with the theme as it was before.
    const half = { ...whole, lessons: whole.lessons.map((l) => (l.id === into ? start.lessons.find((x) => x.id === into)! : l)) };
    const mended = applyStudyRow(half, row, now);
    expect(mended.lessons.find((l) => l.id === into)).toEqual(whole.lessons.find((l) => l.id === into));
    expect(mended.cards).toHaveLength(whole.cards.length);
    // The same again under another id, as an assistant sends it when an answer took too long: nothing new.
    expect(applyStudyRow(whole, { ...row, id: "99999999-2222-4222-8222-222222222222", created_at: "2026-12-21T18:00:00.000000+00:00" }, now)).toBe(whole);
    // An older row read later never takes the place of a newer text.
    const older = { ...row, id: "99999999-1111-4111-8111-111111111111", created_at: "2026-12-20T09:00:00.000000+00:00", body: { ...row.body, themes: [{ ...(row.body as LessonsBody).themes[0], idea: "An older claim about it.", teach: "An older text.", questions: [{ form: "recall", question: "What did the older row ask about this?", answer: "Something else, long before the newer one." }] }] } } as StudyRow;
    expect(applyStudyRow(whole, older, now).lessons.find((l) => l.id === into)!.idea).toBe("A better claim about it.");
  });
});

describe("a schedule", () => {
  it.skipIf(!!process.env.WRITE_FIXTURES)("goes the way both platforms pin", () => {
    for (const c of fx.schedule) expect(answered(c)).toEqual(c.after);
  });

  it("never runs past ten years, however many answers are right", () => {
    const row = (i: number): StudyRow => ({ id: `good-${i}`, kind: "answer", created_at: `2026-12-21T10:${String(i).padStart(2, "0")}:00.000000+00:00`, body: { cardId: "st111111112222-0-0", grade: "good" } });
    const lib = applyStudyRows(applyStudyRows(before, fx.rows.slice(0, 1), now), Array.from({ length: 40 }, (_, i) => row(i)), now);
    const c = lib.cards.find((x) => x.id === "st111111112222-0-0")!;
    expect([c.srs.reps, c.srs.interval]).toEqual([40, INTERVAL_MAX]);
    expect(new Date(c.srs.due).getUTCFullYear()).toBe(2036);
    // One that grew too long before comes back to it.
    expect(review({ ...c.srs, interval: 90_000_000 }, "good", now).interval).toBe(INTERVAL_MAX);
  });
});

describe("the drill of a written theme", () => {
  const lesson = after.lessons.find((l) => l.id === "st222222222222-0")!;
  it("teaches first, asks with choices, and ends on the open question", () => {
    const steps = writtenDrill(lesson, after.cards, now);
    expect(steps[0].kind).toBe("teach");
    expect(steps.slice(1, 4).every((s) => s.kind === "choice")).toBe(true);
    expect(steps[steps.length - 1]).toEqual({ kind: "recall", cardId: "st222222222222-0-3" });
  });
  it("shows nothing first from the second time on", () => {
    const steps = writtenDrill({ ...lesson, sessions: 1 }, after.cards, now);
    expect(steps[0]).toEqual({ kind: "recall", cardId: "st222222222222-0-3" });
    expect(steps.every((s) => s.kind === "recall")).toBe(true);
  });
  it("gives the choices back while a question is being relearned", () => {
    const c = after.cards.find((x) => x.id === "st222222222222-0-0")!;
    expect(stepFor({ ...c, srs: { ...c.srs, state: "learning" } }).kind).toBe("choice");
  });
  it("never asks a question the learner turned down", () => {
    const cards = after.cards.map((c) => (c.id === "st222222222222-0-3" ? { ...c, bad: true as const } : c));
    expect(writtenDrill(lesson, cards, now).some((s) => s.kind !== "teach" && s.cardId === "st222222222222-0-3")).toBe(false);
    expect(cards.filter(isWritten).some((c) => c.bad)).toBe(false);
  });
  it("grades an open answer by its points", () => {
    expect([recallGrade(3, 3, false), recallGrade(3, 3, true), recallGrade(2, 3, false), recallGrade(1, 3, false), recallGrade(0, 3, false)]).toEqual(["good", "hard", "hard", "again", "again"]);
  });
});

describe("the bar every written question meets", () => {
  const bodies = fx.rows.filter((r): r is Extract<StudyRow, { kind: "lessons" }> => r.kind === "lessons" && r.by !== "device" && (r.body as LessonsBody).setId !== "gone");
  it("passes the good ones", () => {
    expect(lessonsProblems(before, bodies[0].body)).toEqual([]);
    expect(lessonsProblems(before, bodies[1].body)).toEqual([]);
    const linked = applyStudyRows(before, fx.rows.slice(0, 2), now);
    const good = (fx.rows[2] as Extract<StudyRow, { kind: "links" }>).body.links[1];
    expect(linksProblems(linked, { links: [good] })).toEqual([]);
  });
  it("connects only ideas an assistant wrote: what a device's model wrote gives way", () => {
    const device = applyStudyRow(applyStudyRows(before, fx.rows.slice(0, 1), now), fx.rows.find((r) => r.kind === "lessons" && r.by === "device")!, now);
    const link = { from: "st111111112222-0", to: device.lessons.find((l) => l.by === "device")!.id, how: "Both show how a price is set by what people can no longer choose." };
    expect(linksProblems(device, { links: [link] }).join()).toMatch(/theme ids from my_library/);
  });
  const ok = bodies[0].body.themes[0].questions[0];
  const bad = (q: Partial<QuestionDraft>) => questionProblems({ ...ok, ...q }).join(" | ");
  it.each<[string, Partial<QuestionDraft>, RegExp]>([
    ["a blank", { question: "Mill says silencing an ____ robs the human race of truth." }, /missing word/],
    ["the page", { question: "What does the passage say about banning a false opinion?" }, /stands alone/],
    ["the author", { question: "Why does the author think banning a false opinion does harm?" }, /stands alone/],
    ["yes or no", { question: "Does Mill think that banning a false opinion does harm?" }, /yes or no/],
    ["pointing words", { question: "This leads to what kind of loss for everybody else?" }, /points at nothing/],
    ["the answer inside", { question: "Why do we lose a clearer grasp of truth from facing error, for Mill?" }, /already contains/],
    ["two wrong answers", { wrong: ["One", "Two"] }, /exactly 3/],
    ["the same choice twice", { wrong: ["One thing here", "one thing here", "Another"] }, /the same/],
    ["all of the above", { wrong: ["All of the above", "The state wastes money on it", "It turns out to be true later"] }, /all of the above/],
    ["a long right answer", { answer: `${ok.answer} and that is why nobody should ever be stopped from speaking, however wrong`, wrong: ["It costs money", "It makes people angry", "It turns out to be true"] }, /longest/],
    ["no reason", { why: "" }, /needs a why/],
    ["a hint that tells", { hint: `It is this: ${ok.answer}` }, /gives the answer away/],
    ["long dashes", { why: "Mill thinks a true belief stays sharp only when tested \u2014 always." }, /dashes/],
    ["giveaway words", { wrong: ["It never works in any country at all", "It always leads to violence in the end", "Everyone finds out about it anyway"] }, /gives them away/],
  ])("sends back %s", (_name, q, why) => {
    expect(bad(q)).toMatch(why);
  });
  it.each<[string, Partial<QuestionDraft>, RegExp]>([
    ["an open question that says its whole answer", { question: "What happens in a shortage? Prices rise when demand exceeds supply." }, /already contains/],
    ["an open question that says every key point", { question: "What happens to prices, which rise in a shortage, when demand exceeds the supply?" }, /already contains/],
    ["a hint that says the whole answer", { hint: "Prices rise when demand exceeds supply." }, /gives the answer away/],
    ["a hint that says every key point", { hint: "Prices that rise, a demand that exceeds the supply" }, /gives the answer away/],
  ])("sends back %s", (_name, q, why) => {
    const open: QuestionDraft = { form: "recall", question: "What does a shortage do to a market, and why?", answer: "Prices rise when demand exceeds supply", points: ["Prices rise", "Demand exceeds supply"], hint: "Picture twenty buyers and ten loaves" };
    expect(questionProblems(open)).toEqual([]);
    expect(questionProblems({ ...open, ...q }).join(" | ")).toMatch(why);
  });
  it("sends back a question or a hint that says a short answer or a number", () => {
    const choice: QuestionDraft = { form: "meaning", question: "Which city named Paris is the French capital?", answer: "Paris", wrong: ["London", "Berlin", "Madrid"], why: "Paris has been the seat of government for centuries." };
    expect(questionProblems(choice).join()).toMatch(/already contains/);
    // Naming the choices is no tell.
    expect(questionProblems({ ...choice, question: "Which of the two is the French capital, Paris or London?" })).toEqual([]);
    const dates: QuestionDraft = { form: "recall", question: "When did the two world wars begin?", answer: "The first began in 1914 and the second in 1939.", points: ["1914", "1939"], hint: "The dates are 1914 and 1939." };
    expect(questionProblems(dates).join()).toMatch(/hint gives the answer away/);
    expect(questionProblems({ ...dates, hint: "Both began within 25 years of each other" })).toEqual([]);
    expect(questionProblems({ ...dates, question: "What began in 1914 and again in 1939?" }).join()).toMatch(/already contains/);
    // One of two dates leaves the other to remember.
    expect(questionProblems({ ...dates, hint: "The first began in 1914." })).toEqual([]);
  });
  it("sends back weak lessons as a whole", () => {
    const t = bodies[0].body.themes[0];
    const p = (theme: Partial<typeof t>) => lessonsProblems(before, { ...bodies[0].body, themes: [{ ...t, ...theme }] }).join(" | ");
    expect(p({ questions: t.questions.slice(0, 2) })).toMatch(/at least 3 questions.*open question/);
    expect(p({ quote: { text: "Mill never wrote this line.", pageId: "lp1" } })).toMatch(/word for word/);
    expect(p({ teach: "Too short." })).toMatch(/teach is too short/);
    expect(p({ title: "Chapter 2" })).toMatch(/name one idea/);
    expect(p({ questions: [...t.questions.slice(0, 3).map((q) => ({ ...q, form: "why" as const })), t.questions[3]] })).toMatch(/all of one form/);
    expect(lessonsProblems(before, { ...bodies[0].body, pageIds: ["nope"] }).join()).toMatch(/not one of this set/);
    expect(lessonsProblems(before, { ...bodies[0].body, setId: "nope" }).join()).toMatch(/no study set/);
    expect(lessonsProblems(after, bodies[0].body).join()).toMatch(/already has it/);
    const item = { title: "X", text: "Y", url: "https://a.b", source: "Z" };
    expect(p({ more: Array.from({ length: 7 }, (_, i) => ({ ...item, url: `https://a.b/${i}` })) })).toMatch(/at most 6 items in more/);
    expect(p({ more: [item, item] })).toMatch(/more: the same address twice/);
    expect(moreBodyProblems(after, { lessonId: "st222222222222-0", items: [{ title: "X", text: "Y", url: "http://a.b", source: "" }] }).join()).toMatch(/https address.*name of its source/);
  });
});
