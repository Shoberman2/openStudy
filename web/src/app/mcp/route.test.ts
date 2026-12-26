import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import cases from "../../../../shared/fixtures/study-cases.json";
import { normalizeLibrary } from "@/engine/library";
import { takeRemembered } from "@/engine/remember";
import { applyStudyRows, takeStudyRows, type LessonsBody, type LinksBody, type MoreBody, type StudyRow } from "@/engine/study";
import { writingGuide } from "@/engine/study-guide";
import { assistant, message } from "@/test/mcp";

const { ALICE, billing, BOB, db } = await vi.hoisted(async () => await import("@/test/database"));
vi.mock("@/lib/server/billing", () => billing);

const { POST, GET, DELETE, OPTIONS } = await import("./route");
const { POST: first } = await import("../api/remember/route");
const { letKeyStudy, makeKey } = await import("@/lib/server/remember");
const { accountLibrary } = await import("@/lib/server/study");

const MCP = "https://openstudy.test/mcp";
const STUDY_TOOLS = ["my_library", "read_pages", "write_lessons", "link_ideas", "add_more", "quiz_me", "save_answer"];
const bodyOf = <T>(id: string) => structuredClone(cases.rows.find((r) => r.id.startsWith(id))!.body) as T;
const LIBERTY = bodyOf<LessonsBody>("1111");
const MORALS = bodyOf<LessonsBody>("2222");
const LINK = bodyOf<LinksBody>("3333").links[1];
const MORE = bodyOf<MoreBody>("4444").items[0];
/** Something to send to each study tool. */
const INPUT: Record<string, Record<string, unknown>> = {
  my_library: {},
  read_pages: { setId: "liberty" },
  write_lessons: LIBERTY,
  link_ideas: { links: [LINK] },
  add_more: { lessonId: "x", items: [MORE] },
  quiz_me: {},
  save_answer: { cardId: "x", grade: "good" },
};

/** The key of an account whose owner lets it study, or not. */
async function key(user: string, study = true): Promise<string> {
  const made = await makeKey(user);
  if (study) await letKeyStudy(user, true);
  return made.key;
}
const library = (user = ALICE, change: Record<string, unknown> = {}) => db.add("library_backups", { user_id: user, library: { ...cases.before, ...change }, version: 7, pages: 5 });
const rows = async () => (await db.rows("study_inbox", "created_at")) as unknown as StudyRow[];
const page = (id: string, text: string, projectId = "liberty") => ({ id, projectId, kind: "screenshot", text, createdAt: "2026-12-01T12:00:00.000Z" });

/** What a tool that writes says when it cannot know whether it did, and one that only reads. */
const MAYBE = "OpenStudy did not answer, so this may or may not have gone through. Send exactly the same again in a minute: that is safe, nothing is saved twice.";
const NOTHING_READ = "OpenStudy did not answer. Try again in a minute.";
/** Holds what assistants send until `n` of them have read the library, so none of them knows of the others. */
function atTheSameTime(n: number) {
  const real = billing.adminClient;
  let here = 0;
  let go = () => {};
  const all = new Promise<void>((ok) => (go = ok));
  return vi.spyOn(billing, "adminClient").mockImplementation(() => {
    const client = real();
    const rpc: typeof client.rpc = async (fn, args) => {
      if (fn === "study_save" && ++here >= n) go();
      if (fn === "study_save") await all;
      return client.rpc(fn, args);
    };
    return { ...client, rpc };
  });
}

/** Holds the first thing that is sent from now on just before it is saved, when it has read the library already. */
function heldBack() {
  const real = billing.adminClient;
  let go = () => {}, arrived = () => {}, first = true;
  const free = new Promise<void>((ok) => (go = ok));
  const there = new Promise<void>((ok) => (arrived = ok));
  const spy = vi.spyOn(billing, "adminClient").mockImplementation(() => {
    const client = real();
    const rpc: typeof client.rpc = async (fn, args) => {
      if (fn === "study_save" && first) {
        first = false;
        arrived();
        await free;
      }
      return client.rpc(fn, args);
    };
    return { ...client, rpc };
  });
  return { there, go: () => (spy.mockRestore(), go()) };
}
/** Alice's account that many minutes later: her rows are that much older. */
async function minutesLater(minutes: number) {
  const sent = await rows();
  await db.reset();
  await library();
  for (const [i, r] of sent.entries()) await db.add("study_inbox", { ...r, created_at: new Date(Date.parse(r.created_at) - minutes * 60_000 + i).toISOString() });
  return assistant(POST, MCP, await key(ALICE));
}

beforeEach(db.reset);

describe("what an assistant is told (spec 54.4)", () => {
  it("lists every tool with a title, what it may do and the permission it needs", async () => {
    const tools = await assistant(POST, MCP, await key(ALICE)).tools();
    expect(tools.map((t) => t.name)).toEqual(["remember", "forget", ...STUDY_TOOLS]);
    for (const t of tools) {
      expect(t.title, t.name).toMatch(/^[A-Z][a-z']+( [a-z']+)+$/);
      expect(Object.keys(t.annotations).sort(), t.name).toEqual(["destructiveHint", "idempotentHint", "openWorldHint", "readOnlyHint"]);
      expect(t.annotations.openWorldHint, t.name).toBe(false);
      expect(t._meta.securitySchemes, t.name).toEqual([{ type: "oauth2", scopes: [STUDY_TOOLS.includes(t.name) ? "study" : "facts"] }]);
      expect(JSON.stringify(t.inputSchema), t.name).not.toMatch(/maxLength":(?!300|600)/);
    }
    const hinted = (hint: string) => tools.filter((t) => t.annotations[hint]).map((t) => t.name);
    expect(hinted("readOnlyHint")).toEqual(["my_library", "read_pages", "quiz_me"]);
    expect(hinted("destructiveHint")).toEqual(["forget", "write_lessons"]);
    // Sent twice, nothing else adds anything twice.
    expect(tools.filter((t) => !t.annotations.idempotentHint).map((t) => t.name)).toEqual(["save_answer"]);
  });

  it("the instructions follow the permission: a key that only saves facts hears nothing about the pages", async () => {
    const both = await assistant(POST, MCP, await key(ALICE)).instructions();
    expect(both).toMatch(/call remember for each eligible question/);
    expect(both).toMatch(/start with my_library/);
    const facts = await assistant(POST, MCP, await key(BOB, false)).instructions();
    expect(facts).toMatch(/call remember for each eligible question/);
    expect(facts).not.toMatch(/my_library/);
    const study = await assistant(POST, MCP, await db.connect(ALICE, ["study"], MCP)).instructions();
    expect(study).toMatch(/start with my_library/);
    expect(study).not.toMatch(/call remember/);
  });
});

describe("permission: a study tool without it reads nothing", () => {
  it.each(STUDY_TOOLS)("%s with a key that may only save facts", async (name) => {
    await library();
    const ai = assistant(POST, MCP, await key(ALICE, false));
    db.calls.length = 0;
    const r = await ai.call(name, INPUT[name]);
    expect(r.failed).toBe(true);
    expect(r.text).toContain('under "Your assistants" turn on "Can read your pages and write lessons"');
    expect(r.meta?.["mcp/www_authenticate"]).toBeUndefined();
    expect(new Set(db.calls)).toEqual(new Set(["remember_keys"]));
    expect(await rows()).toEqual([]);
  });

  it.each(STUDY_TOOLS)("%s for a connection its owner did not let read pages: it may ask again, in the chat", async (name) => {
    await library();
    const ai = assistant(POST, MCP, await db.connect(ALICE, ["facts"], MCP));
    db.calls.length = 0;
    const r = await ai.call(name, INPUT[name]);
    expect(r.failed).toBe(true);
    expect(r.text).toContain('leave "Read your pages and write lessons" on');
    expect(r.meta?.["mcp/www_authenticate"]).toEqual([
      'Bearer resource_metadata="https://openstudy.test/.well-known/oauth-protected-resource/mcp", scope="facts study", error="insufficient_scope", error_description="The user has not allowed this yet"',
    ]);
    expect(new Set(db.calls)).toEqual(new Set(["oauth_token", "oauth_grants"]));
    expect(await rows()).toEqual([]);
  });

  it("the other way around, a connection for pages only saves and removes no facts", async () => {
    const ai = assistant(POST, MCP, await db.connect(ALICE, ["study"], MCP));
    for (const [name, args] of [["remember", { question: "Q?", answer: "A" }], ["forget", { question: "Q?" }]] as const) {
      const r = await ai.call(name, args);
      expect(r.failed).toBe(true);
      expect(r.text).toContain('leave "Save facts and questions for you" on');
    }
    expect(await db.rows("remember_inbox")).toEqual([]);
  });

  it("ends the moment its owner turns it off", async () => {
    await library();
    const ai = assistant(POST, MCP, await key(ALICE));
    expect((await ai.call("my_library")).failed).toBe(false);
    await letKeyStudy(ALICE, false);
    expect((await ai.call("my_library")).failed).toBe(true);
  });
});

describe("before any device has synced", () => {
  it("says what to do, and does not call it an error", async () => {
    const ai = assistant(POST, MCP, await key(ALICE));
    for (const name of STUDY_TOOLS.filter((t) => t !== "save_answer")) {
      const r = await ai.call(name, INPUT[name]);
      expect(r.failed, name).toBe(false);
      expect(r.text, name).toMatch(/open OpenStudy, sign in and let it sync once/);
    }
    expect(await rows()).toEqual([]);
  });

  it("still asks about the facts that were saved", async () => {
    await db.add("remember_inbox", { user_id: ALICE, question: "How far is the Moon?", answer: "About 238,900 miles", created_at: "2026-12-20T10:00:00Z" });
    const ai = assistant(POST, MCP, await key(ALICE));
    const [q] = (await ai.call("quiz_me")).data.questions;
    expect(q).toMatchObject({ question: "How far is the Moon?", answer: "About 238,900 miles" });
    expect((await ai.call("save_answer", { cardId: q.cardId, grade: "good" })).data.saved).toBe(true);
  });
});

describe("my_library", () => {
  it("lists the sets, what is unread, the written themes and the connections, and never page text", async () => {
    await library(ALICE, { projects: [...cases.before.projects, { id: "demo", title: "A Sample", color: "blue", createdAt: "2026-12-01T12:00:00.000Z", sample: true }] });
    await db.add("remember_inbox", { user_id: ALICE, question: "How far is the Moon?", answer: "About 238,900 miles" });
    const ai = assistant(POST, MCP, await key(ALICE));
    const before = await ai.call("my_library");
    expect(before.data).toEqual({
      sets: [
        { id: "liberty", title: "On Liberty", author: "John Stuart Mill", type: "book", pages: 3, unread: 3, themes: [] },
        { id: "morals", title: "The Genealogy of Morals", author: "Friedrich Nietzsche", type: "book", pages: 1, unread: 1, themes: [] },
        { id: "econ", title: "Intro Economics", type: "class", pages: 1, unread: 1, themes: [] },
      ],
      connections: [],
      lookedUp: { setId: "lookedup", facts: 1 },
    });
    const a = (await ai.call("write_lessons", LIBERTY)).data.saved[0].id;
    const b = (await ai.call("write_lessons", MORALS)).data.saved[0].id;
    await ai.call("link_ideas", { links: [{ ...LINK, from: a, to: b }] });
    const after = await ai.call("my_library");
    expect(after.data.sets[0]).toMatchObject({ unread: 0, themes: [{ id: a, title: LIBERTY.themes[0].title, idea: LIBERTY.themes[0].idea }, expect.anything()] });
    expect(after.data.connections).toEqual([{ from: a, to: b, how: LINK.how }]);
    for (const p of cases.before.pages) for (const line of p.text.split("\n").filter((l) => l.length > 30)) expect(before.text + after.text).not.toContain(line);
  });

  it("stays short enough to read in one answer, however large the library is", async () => {
    const n = 700;
    const theme = (i: number, idea: string) => ({ id: `t${i}`, projectId: `s${i % 7}`, title: `Idea Number ${i}`, summary: idea, idea, kind: "theme", order: i, level: 0, sessions: 0, by: "assistant" });
    const sets = Array.from({ length: 7 }, (_, i) => ({ id: `s${i}`, title: `Book ${i}`, color: "blue", createdAt: "2026-12-01T12:00:00.000Z" }));
    const many = (count: number) => ({ projects: sets, pages: [], cards: [], lessons: Array.from({ length: count }, (_, i) => theme(i, "A claim in one sentence that says what this idea is about, and why. ".repeat(2))) });
    await library(ALICE, many(n));
    await library(BOB, many(3 * n));
    const some = await assistant(POST, MCP, await key(ALICE)).call("my_library");
    expect(some.text.length).toBeLessThan(60_000);
    expect(some.data.sets[0].themes).toHaveLength(100);
    expect(some.data.sets[0].themes[0]).toEqual({ id: "t0", title: "Idea Number 0" });
    expect(some.data.note).toMatch(/without their ideas/);
    const lots = await assistant(POST, MCP, await key(BOB)).call("my_library");
    expect(lots.text.length).toBeLessThan(60_000);
    expect(lots.data.sets[0].themes).toBe(300);
    expect(lots.data.note).toMatch(/only counted/);
  });
});

describe("read_pages", () => {
  type Turn = { ids: string[]; left?: number };
  /** Every answer from this one on, sending `next` each time. `then` is what happens after each. */
  const walk = async (ai: ReturnType<typeof assistant>, args: Record<string, unknown>, then?: (ids: string[]) => Promise<void>) => {
    const turns: Turn[] = [];
    for (let next = args; next && turns.length < 20; ) {
      const { data, text } = await ai.call("read_pages", next);
      if (!data) throw new Error(text);
      expect(data.pages.reduce((n: number, p: { text: string }) => n + p.text.length, 0)).toBeLessThanOrEqual(30_000);
      turns.push({ ids: data.pages.map((p: { id: string }) => p.id), left: data.left });
      await then?.(turns.at(-1)!.ids);
      next = data.next;
    }
    return turns;
  };
  const written = (...ids: string[]) => cases.before.projects.map((p) => ({ ...p, written: ids }));

  it("gives the guide first, then the unread pages with their ids", async () => {
    await library();
    const ai = assistant(POST, MCP, await key(ALICE));
    const r = await ai.call("read_pages", { setId: "liberty" });
    expect(Object.keys(r.data)[0]).toBe("guide");
    expect(r.data.guide).toBe(writingGuide("book"));
    expect(r.data.set).toEqual({ id: "liberty", title: "On Liberty", author: "John Stuart Mill", type: "book", themes: [] });
    expect(r.data.pages.map((p: { id: string }) => p.id)).toEqual(["lp1", "lp2", "lp3"]);
    expect(r.data.pages[0]).toEqual({ id: "lp1", page: 33, text: cases.before.pages[0].text });
    expect(r.data).not.toHaveProperty("left");
    expect((await ai.call("read_pages", { setId: "econ" })).data.guide).toBe(writingGuide("class"));
  });

  it("leaves out what was read, unless asked for all or for a page by its id", async () => {
    await library();
    const ai = assistant(POST, MCP, await key(ALICE));
    const [theme] = (await ai.call("write_lessons", { ...LIBERTY, pageIds: ["lp1", "lp2"] })).data.saved;
    const ids = async (args: Record<string, unknown> = {}) => (await ai.call("read_pages", { setId: "liberty", ...args })).data.pages.map((p: { id: string }) => p.id);
    expect(await ids()).toEqual(["lp3"]);
    expect(await ids({ all: true })).toEqual(["lp3", "lp1", "lp2"]);
    expect(await ids({ pageIds: ["lp2", "lp1", "lp2"] })).toEqual(["lp2", "lp1"]);
    await ai.call("write_lessons", { setId: "liberty", pageIds: ["lp3"], themes: [{ addTo: theme.id, questions: bodyOf<LessonsBody>("6666").themes[0].questions }] });
    const done = await ai.call("read_pages", { setId: "liberty" });
    expect(done.failed).toBe(false);
    expect(done.data).toMatchObject({ set: { themes: [{ id: theme.id }, {}] }, pages: [], note: expect.stringMatching(/send all: true/) });
  });

  it("gives at most 30,000 characters at a time, and sending next each time goes through the whole set", async () => {
    const pages = [...Array.from({ length: 10 }, (_, i) => page(`p${i}`, `${i}`.repeat(8_000))), page("long", "x".repeat(30_001)), page("last", "The end of the book.")];
    await library(ALICE, { pages: [page("empty", "  "), ...pages], projects: written("p0", "p1") });
    const ai = assistant(POST, MCP, await key(ALICE));
    expect(await walk(ai, { setId: "liberty" })).toEqual([
      { ids: ["p2", "p3", "p4"], left: 7 },
      { ids: ["p5", "p6", "p7"], left: 4 },
      { ids: ["p8", "p9"], left: 2 },
      { ids: ["long"], left: 2 },
      { ids: ["long", "last"], left: undefined },
    ]);
    expect((await walk(ai, { setId: "liberty", all: true })).flatMap((t) => t.ids)).toEqual(["p2", "p3", "p4", "p5", "p6", "p7", "p8", "p9", "long", "long", "last", "p0", "p1"]);
  });

  it("gives every page once, also when some are written in between, and says where to go on in a few words", async () => {
    const ids = Array.from({ length: 10 }, (_, i) => `p${i}`);
    for (const all of [false, true]) {
      await db.reset();
      await library(ALICE, { pages: ids.map((id) => page(id, id.repeat(6_000))), projects: written("p0", "p1") });
      const ai = assistant(POST, MCP, await key(ALICE));
      const write = (...pageIds: string[]) => db.add("study_inbox", { user_id: ALICE, kind: "lessons", body: { setId: "liberty", pageIds, themes: LIBERTY.themes.slice(0, 1) } });
      await write("p2");
      // Lessons from what was just read, as the guide asks, and once from a page that is still to come.
      let turn = 0;
      const turns = await walk(ai, { setId: "liberty", ...(all ? { all } : {}) }, (now) => write(...now, ...(turn++ ? [] : ["p8"])));
      expect(turns.flatMap((t) => t.ids), String(all)).toEqual([...ids.slice(3), ...(all ? ["p0", "p1", "p2"] : [])]);
    }
    await db.reset();
    await library(ALICE, { pages: Array.from({ length: 900 }, (_, i) => page(crypto.randomUUID(), `${i} `.repeat(300))) });
    const { next, left } = (await assistant(POST, MCP, await key(ALICE)).call("read_pages", { setId: "liberty" })).data;
    expect(left).toBeGreaterThan(800);
    expect(JSON.stringify(next).length).toBeLessThan(120);
  });

  it("gives pages asked for by their ids in that order, each once and to its end, and nothing beyond them", async () => {
    const pages = [...["a", "b", "c"].map((id) => page(id, id.repeat(19_000))), page("long", "x".repeat(40_000)), page("d", "Nobody asked for this one.")];
    for (const read of [[], ["a", "b", "c", "long"]]) {
      await db.reset();
      await library(ALICE, { pages, projects: written(...read) });
      const ai = assistant(POST, MCP, await key(ALICE));
      expect(await walk(ai, { setId: "liberty", pageIds: ["c", "b", "c", "a"] })).toEqual([{ ids: ["c"], left: 2 }, { ids: ["b"], left: 1 }, { ids: ["a"], left: undefined }]);
      expect(await walk(ai, { setId: "liberty", pageIds: ["b", "long", "a"] })).toEqual([{ ids: ["b"], left: 2 }, { ids: ["long"], left: 2 }, { ids: ["long", "a"], left: undefined }]);
      // Such as to check a quote.
      expect(await walk(ai, { setId: "liberty", pageIds: ["a"] })).toEqual([{ ids: ["a"], left: undefined }]);
    }
  });

  it("a page longer than one answer goes on in the next, to its very end", async () => {
    const words = (n: number) => Array.from({ length: n }, (_, i) => `word${i}`).join(" ");
    const long = words(9_000);
    expect(long.length).toBeGreaterThan(75_000);
    await library(ALICE, { pages: [page("long", long), page("after", "What comes after it.")] });
    const ai = assistant(POST, MCP, await key(ALICE));
    const first = (await ai.call("read_pages", { setId: "liberty" })).data;
    expect(first.pages).toEqual([{ id: "long", text: expect.any(String), goesOn: true }]);
    expect(first).toMatchObject({ left: 2, next: { setId: "liberty", from: expect.any(String) }, note: expect.stringMatching(/^This page goes on\. Read the rest of it before you write from it: call read_pages with exactly what is in next\./) });
    const parts = [first.pages[0].text];
    let answer = first;
    while (answer.next && parts.length < 5) {
      answer = (await ai.call("read_pages", answer.next)).data;
      expect(answer.pages[0]).toMatchObject({ id: "long", from: parts.join("").length });
      parts.push(answer.pages[0].text);
    }
    // Nothing is lost or given twice, and no word is cut in two.
    expect(parts.join("")).toBe(long);
    for (const t of parts) expect(t.length).toBeLessThanOrEqual(30_000);
    for (const t of parts.slice(1)) expect(t).toMatch(/^ word/);
    // Its last part leaves room for the page after it, and then nothing is left.
    expect(answer.pages.map((p: { id: string }) => p.id)).toEqual(["long", "after"]);
    expect(answer.pages.at(-1)).toEqual({ id: "after", text: "What comes after it." });
    expect(answer).not.toHaveProperty("next");
    // A place that is not there is refused, with the way out. An empty one is none.
    const nowhere = [first.next.from.replace(/^\d+/, String(long.length)), first.next.from.replace("long", "gone"), "-1", "5", "soon"];
    for (const from of nowhere) for (const args of [{}, { pageIds: ["long"] }]) expect(await ai.call("read_pages", { setId: "liberty", from, ...args }), from).toMatchObject({ failed: true, text: expect.stringMatching(/exactly what was in next, or leave from out/) });
    expect((await ai.call("read_pages", { setId: "liberty", from: "", pageIds: [] })).data).toEqual(first);
  });

  it("refuses a set or a page that is not there, by name", async () => {
    await library(ALICE, { projects: [...cases.before.projects.slice(1), { ...cases.before.projects[0], sample: true }] });
    const ai = assistant(POST, MCP, await key(ALICE));
    for (const setId of ["nowhere", "liberty", ""]) expect(await ai.call("read_pages", { setId })).toMatchObject({ failed: true, text: expect.stringMatching(/no study set with that id/) });
    const r = await ai.call("read_pages", { setId: "morals", pageIds: ["mp1", "lp1", "zz"] });
    expect(r.failed).toBe(true);
    expect(r.text).toMatch(/one of these ids: lp1, zz\./);
  });
});

describe("write_lessons", () => {
  it("saves one row, and answers with the new themes' ids and the themes to connect them with", async () => {
    await library();
    const ai = assistant(POST, MCP, await key(ALICE));
    const morals = await ai.call("write_lessons", MORALS);
    expect(morals.failed).toBe(false);
    const r = await ai.call("write_lessons", LIBERTY);
    const saved = await rows();
    expect(saved.map((s) => [s.kind, s.body])).toEqual([["lessons", MORALS], ["lessons", LIBERTY]]);
    const base = `st${saved[1].id.replace(/-/g, "").slice(0, 12)}`;
    expect(r.data).toEqual({
      saved: LIBERTY.themes.map((t, i) => ({ id: `${base}-${i}`, title: t.title })),
      otherThemes: [{ id: morals.data.saved[0].id, set: "The Genealogy of Morals", title: MORALS.themes[0].title, idea: MORALS.themes[0].idea }],
    });
    // The ids are the ones every device gives them.
    const { lib } = await accountLibrary(ALICE);
    for (const t of r.data.saved) expect(lib.lessons.find((l) => l.id === t.id)?.title).toBe(t.title);
  });

  it("adds to a theme that is there, and says when pages are left", async () => {
    await library();
    const ai = assistant(POST, MCP, await key(ALICE));
    const wrote = await ai.call("write_lessons", { ...LIBERTY, pageIds: ["lp1"] });
    expect(wrote.data).toMatchObject({ unread: 2, note: expect.stringMatching(/call read_pages/) });
    const { id, title } = wrote.data.saved[1];
    const more = await ai.call("write_lessons", { setId: "liberty", pageIds: ["lp2", "lp3"], themes: [{ addTo: id, questions: bodyOf<LessonsBody>("6666").themes[0].questions }] });
    expect(more.data).toEqual({ saved: [{ id, title }], otherThemes: [] });
  });

  it("additions sent again, as when an answer took too long, get the same answer and no second row", async () => {
    await library();
    const ai = assistant(POST, MCP, await key(ALICE));
    const { id } = (await ai.call("write_lessons", LIBERTY)).data.saved[1];
    const [first, second] = bodyOf<LessonsBody>("6666").themes[0].questions;
    const adding = (...questions: LessonsBody["themes"][0]["questions"]) => ({ setId: "liberty", pageIds: ["lp2"], themes: [{ addTo: id, questions, more: [MORE] }] });
    const once = await ai.call("write_lessons", adding(first));
    expect(await rows()).toHaveLength(2);
    expect(await ai.call("write_lessons", adding(first))).toEqual(once);
    expect(await rows()).toHaveLength(2);
    // With anything new in it, it is saved.
    expect((await ai.call("write_lessons", adding(first, second))).data).toEqual(once.data);
    expect(await rows()).toHaveLength(3);
  });

  it("the same lessons sent again get the answer they got the first time", async () => {
    await library();
    const ai = assistant(POST, MCP, await key(ALICE));
    const once = await ai.call("write_lessons", LIBERTY);
    // The database keeps the parts in an order of its own, and an assistant may send them in another one.
    const again = await ai.call("write_lessons", Object.fromEntries(Object.entries(LIBERTY).reverse()));
    expect(again).toEqual(once);
    expect(await rows()).toHaveLength(1);
    // Other lessons with a title the set has are still sent back.
    expect(await ai.call("write_lessons", { ...LIBERTY, pageIds: ["lp1"] })).toMatchObject({ failed: true, text: expect.stringMatching(/this set already has it/) });
    // Once the set was deleted there is nothing they could be the same as.
    await library(BOB);
    const his = assistant(POST, MCP, await key(BOB));
    await his.call("write_lessons", LIBERTY);
    await billing.adminClient().from("library_backups").update({ library: { ...cases.before, projects: cases.before.projects.filter((p) => p.id !== "liberty") } }).eq("user_id", BOB);
    const gone = await his.call("write_lessons", LIBERTY);
    expect(gone).toMatchObject({ failed: true, text: expect.stringMatching(/^Nothing was saved\./) });
  });

  it("refuses lessons for a set that another assistant wrote meanwhile, and says what is there now", async () => {
    await library();
    const [one, other] = [assistant(POST, MCP, await key(ALICE)), assistant(POST, MCP, await db.connect(ALICE, ["study"], MCP))];
    const mine = { ...LIBERTY, pageIds: ["lp1"] };
    const theirs = { ...LIBERTY, pageIds: ["lp1"], themes: LIBERTY.themes.map((t, i) => ({ ...t, title: `Another Name ${i + 1}` })) };
    const held = atTheSameTime(2);
    const answers = await Promise.all([one.call("write_lessons", mine), other.call("write_lessons", theirs)]);
    held.mockRestore();
    expect(await rows()).toHaveLength(1);
    const [saved, late] = [answers.find((r) => !r.failed)!, answers.find((r) => r.failed)!];
    expect(late.text).toMatch(/^Nothing was saved: another assistant, or another call of yours, has just written lessons for this set\./);
    for (const { id, title } of saved.data.saved) expect(late.text).toContain(`${title} (${id})`);
    expect(late.text).toMatch(/2 pages of it are still unread: call read_pages/);
    expect(late.text).toMatch(/only what these themes do not cover yet: more on one of them with addTo and its id/);
    // What it does next works: it has read what the other one wrote.
    const more = await other.call("write_lessons", { setId: "liberty", pageIds: ["lp2", "lp3"], themes: [{ addTo: saved.data.saved[1].id, questions: bodyOf<LessonsBody>("6666").themes[0].questions }] });
    expect(more.failed).toBe(false);
    expect(await rows()).toHaveLength(2);
  });

  it("two assistants with a set each do not wait for one another", async () => {
    await library();
    const [one, other] = [assistant(POST, MCP, await key(ALICE)), assistant(POST, MCP, await db.connect(ALICE, ["study"], MCP))];
    const held = atTheSameTime(2);
    const answers = await Promise.all([one.call("write_lessons", LIBERTY), other.call("write_lessons", MORALS)]);
    held.mockRestore();
    expect(answers.map((r) => r.failed)).toEqual([false, false]);
    expect(await rows()).toHaveLength(2);
  });

  it("sends weak lessons back with every problem, and saves nothing", async () => {
    await library();
    const ai = assistant(POST, MCP, await key(ALICE));
    const weak = structuredClone(LIBERTY);
    weak.themes[0].questions[0].question = "What does the author say on this page?";
    weak.themes[0].questions[1].wrong = ["One wrong answer only"];
    weak.themes[1].title = "";
    weak.pageIds.push("mp1");
    weak.about = { text: "An essay.", sources: [{ title: "", url: "https://en.wikipedia.org/wiki/On_Liberty" }, { title: "Elsewhere", url: "javascript:alert(1)" }] };
    const r = await ai.call("write_lessons", weak as unknown as Record<string, unknown>);
    expect(r.failed).toBe(true);
    expect(r.text).toMatch(/^Nothing was saved\. Fix every problem below, then send all the themes again/);
    for (const problem of [/leans on something the learner will not see/, /exactly 3 wrong answers/, /needs a title that names the idea/, /page mp1 is not one of this set's pages/, /the source "https:\/\/en\.wikipedia\.org\/wiki\/On_Liberty" needs a title/, /the source "Elsewhere" needs/])
      expect(r.text).toMatch(problem);
    expect(await rows()).toEqual([]);
  });

  it("lets the gate judge what is missing or too long, in its own words", async () => {
    await library();
    const ai = assistant(POST, MCP, await key(ALICE));
    const r = await ai.call("write_lessons", { setId: "liberty", pageIds: [], themes: [{ questions: [{ form: "quiz", question: "Q".repeat(2_000), answer: "A" }] }] });
    expect(r.failed).toBe(true);
    for (const problem of [/pageIds must list every page/, /needs the idea as one full sentence/, /its form must be one of meaning, why/, /the question is too long/]) expect(r.text).toMatch(problem);
  });

  it("refuses more than 200 KB before it looks at anything", async () => {
    await library();
    const ai = assistant(POST, MCP, await key(ALICE));
    db.calls.length = 0;
    const r = await ai.call("write_lessons", { ...LIBERTY, about: { text: "é".repeat(100 * 1024) } });
    expect(r).toMatchObject({ failed: true, text: expect.stringMatching(/more than 200 KB/) });
    expect(db.calls).not.toContain("library_backups");
    expect(await rows()).toEqual([]);
  });

  it("stops at 300 things in a day", async () => {
    await library();
    await Promise.all(Array.from({ length: 300 }, () => db.add("study_inbox", { user_id: ALICE, kind: "answer", body: { cardId: "x", grade: "good" } })));
    const r = await assistant(POST, MCP, await key(ALICE)).call("write_lessons", LIBERTY);
    expect(r).toMatchObject({ failed: true, text: expect.stringMatching(/took 300 things from assistants in the last day.*Try again tomorrow/) });
    expect(await rows()).toHaveLength(300);
  });

  it("offers at most 60 themes to connect with, the closest ones when there are more", async () => {
    const theme = (i: number, title: string, idea: string) => ({ id: `t${i}`, projectId: "morals", title, summary: idea, idea, kind: "theme", order: i, level: 0, sessions: 0, by: "assistant" });
    await library(ALICE, { lessons: [...Array.from({ length: 80 }, (_, i) => theme(i, `Baking ${i}`, "Bread rises because yeast makes gas.")), theme(80, "Censors Lose Too", "Whoever silences an opinion loses the chance to test the truth of their own.")] });
    const { otherThemes } = (await assistant(POST, MCP, await key(ALICE)).call("write_lessons", LIBERTY)).data;
    expect(otherThemes).toHaveLength(60);
    expect(otherThemes[0].title).toBe("Censors Lose Too");
  });
});

describe("link_ideas and add_more", () => {
  /** Two books with a theme each. */
  async function twoThemes() {
    await library();
    const ai = assistant(POST, MCP, await key(ALICE));
    const from = (await ai.call("write_lessons", LIBERTY)).data.saved[0].id as string;
    const to = (await ai.call("write_lessons", MORALS)).data.saved[0].id as string;
    return { ai, from, to };
  }

  it("connects two themes once, and its question is one about both", async () => {
    const { ai, from, to } = await twoThemes();
    const link = { ...LINK, from, to, question: { ...LINK.question!, form: "something else" } };
    expect((await ai.call("link_ideas", { links: [link] })).data).toEqual({ saved: 1 });
    expect((await rows())[2].body).toEqual({ links: [{ ...LINK, from, to }] });
    const again = await ai.call("link_ideas", { links: [{ ...link, from: to, to: from }] });
    expect(again).toMatchObject({ failed: false, text: expect.stringMatching(/connected already/) });
    expect(await rows()).toHaveLength(3);
  });

  it("sends a weak connection back", async () => {
    const { ai, from, to } = await twoThemes();
    const other = (await ai.call("my_library")).data.sets[0].themes[1].id;
    const r = await ai.call("link_ideas", { links: [{ from, to: "t-none", how: "Both." }, { from, to, how: "Both." }, { from, to: other, how: LINK.how }] });
    expect(r.failed).toBe(true);
    for (const problem of [/Connection 1: from and to must be theme ids/, /Connection 2: how must explain the connection/, /Connection 3: both themes are in the same set/]) expect(r.text).toMatch(problem);
    expect(await rows()).toHaveLength(2);
  });

  it("adds what was looked up to a theme, and refuses it without a real address or a theme", async () => {
    const { ai, from } = await twoThemes();
    expect((await ai.call("add_more", { lessonId: from, items: [MORE] })).data).toEqual({ saved: 1 });
    expect((await accountLibrary(ALICE)).lib.lessons.find((l) => l.id === from)?.more?.at(-1)).toMatchObject(MORE);
    expect(await ai.call("add_more", { lessonId: from, items: [{ ...MORE, url: "http://example.com" }] })).toMatchObject({ failed: true, text: expect.stringMatching(/https address/) });
    expect(await ai.call("add_more", { lessonId: "nope", items: [MORE] })).toMatchObject({ failed: true, text: expect.stringMatching(/no theme with that id/) });
    // A question about two themes needs its connection, which only link_ideas saves.
    const both = { ...bodyOf<LessonsBody>("6666").themes[0].questions[1], form: "connect" };
    expect(await ai.call("add_more", { lessonId: from, items: [MORE], questions: [both] })).toMatchObject({ failed: true, text: expect.stringMatching(/question "Which two kinds.*connections go in link_ideas, not here/) });
    expect(await rows()).toHaveLength(3);
  });

  it("add_more sent again adds nothing twice, and keeps only what the theme does not have yet", async () => {
    const { ai, from } = await twoThemes();
    const kept = async () => (await rows()).slice(2).map(({ body }) => ((body as MoreBody).questions ?? []).map((q) => q.question));
    // The theme has the first of these already.
    const [there, fresh] = bodyOf<LessonsBody>("6666").themes[0].questions;
    const more = { lessonId: from, items: [MORE], questions: [there, fresh] };
    expect((await ai.call("add_more", more)).data).toEqual({ saved: 1, questions: 1 });
    expect(await ai.call("add_more", { ...more, questions: [fresh] })).toMatchObject({ failed: false, text: "Nothing to save: that theme has all of this already." });
    expect(await kept()).toEqual([[fresh.question]]);
    // The same words in capitals are the same question, and one sent twice at once is asked once.
    const next = { ...fresh, question: "Which two pressures on a person does Mill want held back?" };
    expect((await ai.call("add_more", { lessonId: from, items: [], questions: [{ ...fresh, question: fresh.question.toUpperCase() }, next, next] })).data).toEqual({ saved: 0, questions: 1 });
    // A new text for the same address is something new.
    expect((await ai.call("add_more", { lessonId: from, items: [{ ...MORE, text: "Mill wrote it with Harriet Taylor." }] })).data).toEqual({ saved: 1 });
    expect(await kept()).toEqual([[fresh.question], [next.question], []]);
  });

  it("add_more sent again within 10 minutes changes nothing and gets its first answer, also when another assistant corrected the item since", async () => {
    const { ai, from } = await twoThemes();
    const now = async () => (await accountLibrary(ALICE)).lib.lessons.find((l) => l.id === from)?.more?.filter((m) => m.url === MORE.url).map((m) => m.text);
    // The theme has the first of these questions already, and has both once this was saved.
    const more = { lessonId: from, items: [MORE], questions: bodyOf<LessonsBody>("6666").themes[0].questions };
    const better = { ...MORE, text: "Mill wrote it with Harriet Taylor." };
    const once = await ai.call("add_more", more);
    expect(once.data).toEqual({ saved: 1, questions: 1 });
    await ai.call("add_more", { lessonId: from, items: [better] });
    const kept = await rows();
    for (const same of [more, { ...more, items: [Object.fromEntries(Object.entries(MORE).reverse())] }]) expect(await ai.call("add_more", same)).toEqual(once);
    expect([await rows(), await now()]).toEqual([kept, [better.text]]);
    // Anything else in it is something else.
    expect((await ai.call("add_more", { ...more, questions: [] })).data).toEqual({ saved: 1 });
    expect(await now()).toEqual([MORE.text]);
    // Later on, it is meant: what it says comes back.
    await ai.call("add_more", { lessonId: from, items: [{ ...better, text: "Corrected once more." }] });
    const after = await minutesLater(10);
    expect((await after.call("add_more", more)).data).toEqual({ saved: 1 });
    expect(await now()).toEqual([MORE.text]);
  });

  it("and one that is still on its way is the same one, whatever was saved before it arrived", async () => {
    const { ai, from } = await twoThemes();
    const [, fresh] = bodyOf<LessonsBody>("6666").themes[0].questions;
    const more = { lessonId: from, items: [MORE], questions: [fresh] };
    const late = heldBack();
    const slow = ai.call("add_more", more);
    await late.there;
    // Another assistant adds the same question, so the one sent again leaves it out; then the item is corrected.
    await ai.call("add_more", { lessonId: from, items: [], questions: [fresh] });
    expect((await ai.call("add_more", more)).data).toEqual({ saved: 1 });
    await ai.call("add_more", { lessonId: from, items: [{ ...MORE, text: "Mill wrote it with Harriet Taylor." }] });
    const kept = await rows();
    late.go();
    expect(await slow).toMatchObject({ failed: false, data: { saved: 1 } });
    expect(await rows()).toEqual(kept);
  });
});

describe("quiz_me and save_answer", () => {
  it("gives questions with their answers, and an answer counts", async () => {
    await library();
    const ai = assistant(POST, MCP, await key(ALICE));
    expect((await ai.call("quiz_me")).data).toEqual({ questions: [], left: 0, note: expect.stringMatching(/write lessons from the user's pages first/) });
    await ai.call("write_lessons", LIBERTY);
    const { questions, left } = (await ai.call("quiz_me", { setId: "liberty", count: 3 })).data;
    expect(questions).toHaveLength(3);
    expect(left).toBe(LIBERTY.themes.flatMap((t) => t.questions).length - 3);
    expect(questions[0]).toMatchObject({ cardId: expect.any(String), set: "On Liberty", theme: LIBERTY.themes[0].title, question: expect.any(String), answer: expect.any(String) });
    const r = await ai.call("save_answer", { cardId: questions[0].cardId, grade: "good" });
    expect(r.data).toEqual({ saved: true, asksAgain: "tomorrow" });
    expect((await rows()).at(-1)).toMatchObject({ kind: "answer", body: { cardId: questions[0].cardId, grade: "good" } });
    expect((await ai.call("quiz_me", { count: 20 })).data.questions.map((q: { cardId: string }) => q.cardId)).not.toContain(questions[0].cardId);
  });

  it("says when the next one is due when all were answered", async () => {
    await library(ALICE);
    const ai = assistant(POST, MCP, await key(ALICE));
    await ai.call("write_lessons", MORALS);
    const { questions } = (await ai.call("quiz_me", { count: 20 })).data;
    for (const q of questions) await ai.call("save_answer", { cardId: q.cardId, grade: "good" });
    const { data } = await ai.call("quiz_me");
    expect(data).toMatchObject({ questions: [], nextDue: "within a day", note: expect.stringMatching(/Nothing is due right now/) });
  });

  it("says in days when a question comes back, and takes the same answer sent again for the same one", async () => {
    await library();
    const ai = assistant(POST, MCP, await key(ALICE));
    const sent = (kind: string, body: unknown, minutes: number) => db.add("study_inbox", { user_id: ALICE, kind, body, created_at: new Date(Date.now() - minutes * 60_000).toISOString() });
    await sent("lessons", LIBERTY, 3 * 24 * 60);
    const { lib } = await accountLibrary(ALICE);
    const [a, b, c, d] = lib.cards.filter((x) => x.by === "assistant").map((x) => x.id);
    // Known yesterday and today.
    await sent("answer", { cardId: a, grade: "good" }, 24 * 60);
    expect((await ai.call("save_answer", { cardId: a, grade: "good" })).data).toEqual({ saved: true, asksAgain: "in 3 days" });
    // Also when another question was answered in between.
    await ai.call("save_answer", { cardId: d, grade: "good" });
    const kept = (await rows()).length;
    expect((await ai.call("save_answer", { cardId: a, grade: "good" })).data).toEqual({ saved: true, asksAgain: "in 3 days" });
    expect(await rows()).toHaveLength(kept);
    // Another grade is another answer, and so is the same one once ten minutes have passed.
    expect((await ai.call("save_answer", { cardId: a, grade: "again" })).data).toEqual({ saved: true, asksAgain: "in a few minutes" });
    await sent("answer", { cardId: b, grade: "again" }, 11);
    await ai.call("save_answer", { cardId: b, grade: "again" });
    // Right, then wrong, then right: the last one is a new try, not the first one again.
    for (const grade of ["good", "again", "good"]) await ai.call("save_answer", { cardId: c, grade });
    const given = (await rows()).filter((r) => r.kind === "answer").map((r) => r.body as { cardId: string; grade: string });
    expect([a, b, c].map((id) => given.filter((x) => x.cardId === id).map((x) => x.grade))).toEqual([["good", "good", "again"], ["again", "again"], ["good", "again", "good"]]);
  });

  it("refuses a set or a question that is not there, and any other grade", async () => {
    await library();
    const ai = assistant(POST, MCP, await key(ALICE));
    expect(await ai.call("quiz_me", { setId: "nowhere" })).toMatchObject({ failed: true, text: expect.stringMatching(/no study set/) });
    expect(await ai.call("save_answer", { cardId: "nope", grade: "good" })).toMatchObject({ failed: true, text: expect.stringMatching(/no question with that id/) });
    expect((await ai.call("save_answer", { cardId: "c1", grade: "easy" })).failed).toBe(true);
    expect(await rows()).toEqual([]);
  });
});

describe("an account's own", () => {
  it("another account's assistant finds none of it", async () => {
    await library(ALICE);
    await library(BOB, { projects: [], pages: [], lessons: [], cards: [] });
    const alice = assistant(POST, MCP, await key(ALICE));
    const bob = assistant(POST, MCP, await key(BOB));
    const theme = (await alice.call("write_lessons", LIBERTY)).data.saved[0].id;
    const card = (await alice.call("quiz_me")).data.questions[0].cardId;
    expect((await bob.call("my_library")).data).toEqual({ sets: [], connections: [] });
    for (const [name, args] of [["read_pages", { setId: "liberty" }], ["write_lessons", LIBERTY], ["add_more", { lessonId: theme, items: [MORE] }], ["save_answer", { cardId: card, grade: "good" }]] as const)
      expect((await bob.call(name, args as Record<string, unknown>)).failed, name).toBe(true);
    expect((await rows()).map((r) => (r as unknown as { user_id: string }).user_id)).toEqual([ALICE]);
  });

  it("two accounts with the same book never see each other's lessons or facts", async () => {
    await library(ALICE);
    await library(BOB);
    const alice = assistant(POST, MCP, await key(ALICE));
    const bob = assistant(POST, MCP, await key(BOB));
    await alice.call("write_lessons", LIBERTY);
    await alice.call("remember", { question: "How far is the Moon?", answer: "About 238,900 miles" });
    const his = (await bob.call("my_library")).data;
    expect(his.sets[0]).toMatchObject({ id: "liberty", unread: 3, themes: [] });
    expect(his).not.toHaveProperty("lookedUp");
    expect((await alice.call("my_library")).data).toMatchObject({ sets: [{ unread: 0 }, {}, {}], lookedUp: { facts: 1 } });
  });

  it("the server's view is the one a device gets from the same rows", async () => {
    await library();
    // Not a kind only a newer server knows, nor what a device's own model wrote, which stays on the device.
    for (const r of cases.rows.filter((r) => r.kind !== "something-newer" && !("by" in r))) await db.add("study_inbox", { id: r.id, user_id: ALICE, kind: r.kind, body: r.body, created_at: r.created_at });
    const now = new Date(cases.now);
    const { lib, version } = await accountLibrary(ALICE, now);
    expect(version).toBe(7);
    // Read from the database as a device does: it writes a time in its own way.
    const device = applyStudyRows(normalizeLibrary(cases.before as never, now), await rows(), now);
    expect(lib.lessons).toEqual(device.lessons);
    expect(lib.projects).toEqual(device.projects);
    expect(lib.cards.map((c) => c.id)).toEqual(device.cards.map((c) => c.id));
  });

  it("once a device has taken the rows, nothing is there twice, and what gave way stays away", async () => {
    const now = new Date(cases.now);
    const before = normalizeLibrary(cases.before as never, now);
    const lessons = cases.rows.find((r) => r.id.startsWith("1111"))!;
    const questions = bodyOf<LessonsBody>("6666").themes[0].questions.slice(1);
    const sent = [lessons, { id: "77777777-7777-4777-8777-777777777777", kind: "more", created_at: cases.now, body: { lessonId: "st111111112222-0", items: [], questions } }] as unknown as StudyRow[];
    const device = takeStudyRows(before, sent, null, now).lib;
    expect(device.cards.filter((c) => c.id.startsWith("st7777"))).toHaveLength(1);
    // Saving the copy keeps what only the older copy has: the themes that gave way on the device.
    const both = <T extends { id: string }>(a: T[], b: T[]) => [...a, ...b.filter((x) => !a.some((y) => y.id === x.id))];
    const copy = { ...device, lessons: both(device.lessons, before.lessons), cards: both(device.cards, before.cards) };
    expect(copy.lessons.length).toBeGreaterThan(device.lessons.length);
    await library(ALICE, copy);
    for (const r of sent) await db.add("study_inbox", { ...r, user_id: ALICE });
    const { lib } = await accountLibrary(ALICE, now);
    expect(lib.cards.map((c) => c.id).sort()).toEqual(device.cards.map((c) => c.id).sort());
    expect(lib.lessons.map((l) => l.id).sort()).toEqual(device.lessons.map((l) => l.id).sort());
  });

  it("a fact the user removed is not asked, also when a device has not synced that yet", async () => {
    await library();
    const ai = assistant(POST, MCP, await key(ALICE));
    await ai.call("remember", { question: "How far is the Moon?", answer: "About 238,900 miles" });
    const about = async () => (await ai.call("quiz_me", { setId: "lookedup" })).data.questions?.length;
    // The day after it was saved, as a device does it.
    vi.setSystemTime(Date.now() + 2 * 86_400_000);
    expect(await about()).toBe(1);
    await ai.call("forget", { question: "how far is the moon" });
    expect((await ai.call("my_library")).data).not.toHaveProperty("lookedUp");
    vi.useRealTimers();
  });

  it("nor is one that a device had already put in the copy", async () => {
    const row = { id: "0f0f0f0f-0000-4000-8000-000000000001", question: "How far is the Moon?", answer: "About 238,900 miles", source: null, created_at: "2026-12-20T10:00:00.000Z" };
    const { lib } = takeRemembered(normalizeLibrary(cases.before as never), [row]);
    await library(ALICE, { projects: lib.projects, lessons: lib.lessons, cards: lib.cards });
    const ai = assistant(POST, MCP, await key(ALICE));
    expect((await ai.call("quiz_me", { setId: "lookedup" })).data.questions).toHaveLength(1);
    await db.add("remember_forgotten", { user_id: ALICE, row_id: row.id, by: "app", saved_at: row.created_at });
    expect((await ai.call("quiz_me")).data.questions).toEqual([]);
  });
});

describe("when something is wrong on the way", () => {
  afterEach(() => vi.restoreAllMocks());

  it("a tool that cannot reach the account says so plainly, and the log holds nothing private", async () => {
    await library();
    const ai = assistant(POST, MCP, await key(ALICE));
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    const from = billing.adminClient;
    vi.spyOn(billing, "adminClient").mockImplementation(() => {
      const client = from();
      return { ...client, from: (table: string) => (table === "library_backups" ? (() => { throw Object.assign(new Error("secret table detail"), { code: "08006" }); })() : client.from(table)) } as ReturnType<typeof from>;
    });
    for (const name of STUDY_TOOLS) {
      log.mockClear();
      expect(await ai.call(name, INPUT[name]), name).toMatchObject({ failed: true, text: ["my_library", "read_pages", "quiz_me"].includes(name) ? NOTHING_READ : MAYBE });
      expect(log.mock.calls, name).toEqual([["assistant tool failed", "08006"]]);
    }
  });

  it("an answer lost on its way claims nothing, and sending the same again is safe with every tool that writes", async () => {
    await library();
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    const ai = assistant(POST, MCP, await key(ALICE));
    const morals = (await ai.call("write_lessons", MORALS)).data.saved[0].id;
    const kept = async () => Promise.all(["study_inbox", "remember_inbox", "remember_forgotten"].map(async (t) => (await db.rows(t)).length));
    const lost = async (name: string, args: Record<string, unknown>, saved: number[]) => {
      db.state.lost = true;
      expect(await ai.call(name, args), name).toMatchObject({ failed: true, text: MAYBE });
      expect(db.state.lost, name).toBe(false);
      expect(await kept(), name).toEqual(saved);
      const again = await ai.call(name, args);
      expect(again.failed, `${name}: ${again.text}`).toBe(false);
      expect(await kept(), name).toEqual(saved);
      return again;
    };
    const { saved } = (await lost("write_lessons", LIBERTY, [2, 0, 0])).data;
    expect(saved.map((t: { title: string }) => t.title)).toEqual(LIBERTY.themes.map((t) => t.title));
    await lost("link_ideas", { links: [{ ...LINK, from: saved[0].id, to: morals }] }, [3, 0, 0]);
    await lost("add_more", { lessonId: saved[0].id, items: [MORE], questions: [bodyOf<LessonsBody>("6666").themes[0].questions[1]] }, [4, 0, 0]);
    const { cardId } = (await ai.call("quiz_me")).data.questions[0];
    expect((await lost("save_answer", { cardId, grade: "good" }, [5, 0, 0])).data).toEqual({ saved: true, asksAgain: "tomorrow" });
    await lost("remember", { question: "How far is the Moon?", answer: "About 238,900 miles" }, [5, 1, 0]);
    expect(new Set(log.mock.calls.map(([what]) => what))).toEqual(new Set(["assistant tool failed"]));
  });

  it("forget does not promise that: a fact saved anew since would go too, and it says so", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    const ai = assistant(POST, MCP, await key(ALICE));
    const question = "How far is the Moon?";
    await ai.call("remember", { question, answer: "238 miles" });
    db.state.lost = true;
    const unless = "OpenStudy did not answer, so that fact may or may not have been removed. Send exactly the same again in a minute, unless the question was saved anew since: that would be removed too.";
    expect(await ai.call("forget", { question })).toMatchObject({ failed: true, text: unless });
    await ai.call("remember", { question, answer: "About 238,900 miles" });
    await ai.call("forget", { question });
    expect(await db.rows("remember_inbox")).toEqual([]);
  });

  it("the same thing sent twice at once is saved once", async () => {
    await library();
    const ai = assistant(POST, MCP, await key(ALICE));
    const twice = async (name: string, args: Record<string, unknown>) => {
      const held = atTheSameTime(2);
      const [a, b] = await Promise.all([ai.call(name, args), ai.call(name, args)]);
      held.mockRestore();
      expect(a.failed, `${name}: ${a.text}`).toBe(false);
      expect(b, name).toEqual(a);
      return a.data;
    };
    const [from] = (await twice("write_lessons", LIBERTY)).saved;
    const [to] = (await twice("write_lessons", MORALS)).saved;
    await twice("link_ideas", { links: [{ ...LINK, from: from.id, to: to.id }] });
    await twice("add_more", { lessonId: from.id, items: [], questions: [bodyOf<LessonsBody>("6666").themes[0].questions[1]] });
    await twice("save_answer", { cardId: (await ai.call("quiz_me")).data.questions[0].cardId, grade: "hard" });
    expect((await rows()).map((r) => r.kind)).toEqual(["lessons", "lessons", "links", "more", "answer"]);
  });

  it("an account server that is out of reach is a 503, never a 401 that would make an assistant sign in again", async () => {
    const k = await key(ALICE);
    db.state.down = true;
    const res = await POST(message(MCP, k, "tools/list"));
    expect(res.status).toBe(503);
    expect(res.headers.get("www-authenticate")).toBeNull();
    db.state.down = false;
    db.state.on = false;
    expect((await POST(message(MCP, k, "tools/list"))).status).toBe(503);
  });

  it("a missing or wrong token is a 401 that says where to sign in, for the address that was asked", async () => {
    const none = await POST(message(MCP, null, "tools/list"));
    expect(none.status).toBe(401);
    expect(none.headers.get("www-authenticate")).toBe('Bearer resource_metadata="https://openstudy.test/.well-known/oauth-protected-resource/mcp", scope="facts study"');
    const wrong = await first(message("https://openstudy.test/api/remember", "osa_wrong", "tools/list"));
    expect(wrong.status).toBe(401);
    expect(wrong.headers.get("www-authenticate")).toMatch(/^Bearer resource_metadata="https:\/\/openstudy\.test\/\.well-known\/oauth-protected-resource\/api\/remember", scope="facts study", error="invalid_token"/);
    for (const verb of [GET, DELETE]) expect((await verb(new Request(MCP, { method: verb === GET ? "GET" : "DELETE" }))).status).toBe(401);
  });

  it("a token works at its own address only; a key at both", async () => {
    const other = "https://openstudy.test/api/remember";
    const t = await db.connect(ALICE, ["facts", "study"], MCP);
    expect((await POST(message(MCP, t, "tools/list"))).status).toBe(200);
    expect((await first(message(other, t, "tools/list"))).status).toBe(401);
    const k = await key(ALICE);
    expect((await POST(message(MCP, k, "tools/list"))).status).toBe(200);
    expect((await first(message(other, k, "tools/list"))).status).toBe(200);
  });

  it("a request over 1 MB is refused unread", async () => {
    const res = await POST(message(MCP, await key(ALICE), "tools/call", { name: "write_lessons", arguments: { x: "x".repeat(1024 * 1024) } }));
    expect(res.status).toBe(413);
  });

  it("an assistant that runs in a browser may call it from its own site", async () => {
    const asked = OPTIONS(new Request(MCP, { method: "OPTIONS", headers: { origin: "https://assistant.test", "access-control-request-headers": "authorization, mcp-protocol-version" } }));
    expect(asked.status).toBe(204);
    expect(asked.headers.get("access-control-allow-headers")).toBe("authorization, mcp-protocol-version");
    for (const res of [asked, await POST(message(MCP, null, "tools/list")), await POST(message(MCP, await key(ALICE), "tools/list"))]) expect(res.headers.get("access-control-allow-origin")).toBe("*");
    expect((await POST(message(MCP, null, "tools/list"))).headers.get("access-control-expose-headers")).toMatch(/www-authenticate/);
  });
});
