// node --test tools/writer/*.test.mjs
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";
import { pathToFileURL } from "node:url";
import { afterRun, connection, fresh, held, LIMITS, longest, needsSignIn, planStop, signInOf, startDay, toWrite } from "./writer.mjs";

const now = new Date("2026-12-26T15:00:00Z");
const set = { id: "s1", title: "The Red Mirror", unread: 9 };
const failed = (s, x) => afterRun(s, x, { left: x, why: "x" }, now);

test("a set that failed twice as it is waits for new pages", () => {
  let s = failed(fresh(), set);
  assert.equal(toWrite(s, [set]).length, 1);
  s = failed(s, set);
  assert.equal(toWrite(s, [set]).length, 0);
  assert.equal(toWrite(s, [{ ...set, unread: 11 }]).length, 1);
  assert.equal(toWrite(s, [{ id: "s2", unread: 0 }]).length, 0);
});

test("another page is a new try, also when as many are unread as before", () => {
  const one = { id: "s1", title: "The Red Mirror", unread: 1, fingerprint: "aa" };
  const s = failed(failed(fresh(), one), one);
  assert.equal(toWrite(s, [one]).length, 0);
  assert.equal(toWrite(s, [{ ...one, fingerprint: "bb" }]).length, 1);
  assert.equal(failed(s, { ...one, fingerprint: "bb" }).tries.s1.times, 1);
});

test("some pages written is progress, three empty runs in a row pause it", () => {
  let s = afterRun(failed(fresh(), set), set, { left: { ...set, unread: 4 }, why: "too long" }, now);
  assert.deepEqual([s.failsInARow, s.tries], [0, {}]);
  // Pages that came in while it wrote do not make it an empty run.
  s = afterRun(failed(fresh(), { ...set, fingerprint: "aa" }), { ...set, fingerprint: "aa" }, { left: { ...set, unread: 30, fingerprint: "bb" } }, now);
  assert.deepEqual([s.failsInARow, s.tries], [0, {}]);
  for (const id of ["a", "b", "c"]) s = afterRun(s, { ...set, id }, { left: { ...set, id }, why: "no answer" }, now);
  assert.match(held(s, now), /3 runs in a row wrote nothing. The last one: no answer/);
});

test("the day's runs start again the next day", () => {
  const s = { ...startDay(fresh(), now), runs: LIMITS.runsPerDay };
  assert.equal(startDay(s, now).runs, LIMITS.runsPerDay);
  assert.equal(startDay(s, new Date(now.getTime() + 24 * 3600_000)).runs, 0);
});

const FIVE = 1798290000, WEEK = 1798604400;
const iso = (seconds) => new Date(seconds * 1000).toISOString();
const usage = (five, seven, more) => ({ status: "allowed", resetsAt: WEEK, isUsingOverage: false, unifiedWindows: { five_hour: { utilization: five, resetsAt: FIVE }, seven_day: { utilization: seven, resetsAt: WEEK } }, ...more });

test("at 85% of the plan it finishes its set and waits, at 95% it stops at once", () => {
  assert.equal(planStop(null), null);
  assert.equal(planStop(usage(0.2, 0.7)), null);
  assert.deepEqual(planStop(usage(0.2, 0.9)), { until: iso(WEEK), why: "90% of the plan's limit is used", now: false });
  assert.deepEqual(planStop(usage(0.96, 0.2)), { until: iso(FIVE), why: "96% of the plan's limit is used", now: true });
  // One window is nearly gone and the other full enough to wait for: at once, and until the later reset.
  assert.deepEqual(planStop(usage(0.95, 0.86)), { until: iso(WEEK), why: "95% of the plan's limit is used", now: true });
  // A report that names one window only.
  assert.deepEqual(planStop({ status: "allowed_warning", utilization: 0.97, resetsAt: FIVE }), { until: iso(FIVE), why: "97% of the plan's limit is used", now: true });
  assert.equal(planStop({ status: "allowed_warning", utilization: 0.8, resetsAt: FIVE }), null);
});

test("it stops at once when the limit is reached or more would cost money", () => {
  assert.deepEqual(planStop(usage(0.2, 0.7, { status: "rejected" })), { until: iso(WEEK), why: "the plan's limit is reached", now: true });
  assert.match(planStop(usage(0.2, 0.7, { isUsingOverage: true })).why, /cost money/);
  const s = { ...fresh(), plan: { until: new Date(now.getTime() + 3600_000).toISOString(), why: "the plan's limit is reached" } };
  assert.match(held(s, now), /^Waiting until .*the plan's limit is reached$/);
  assert.equal(held(s, new Date(now.getTime() + 2 * 3600_000)), null);
});

test("everything that holds it up is named, until each is over", () => {
  const at = (hours) => new Date(now.getTime() + hours * 3600_000);
  const s = { ...fresh(), paused: { why: "no key" }, plan: { until: at(50).toISOString(), why: "90% is used" }, waitUntil: at(1).toISOString(), waitWhy: "a new sign-in" };
  const named = (s, hours) => (held(s, at(hours)) ?? "").split("\n").map((l) => l.replace(/^(Waiting) until .*?: /, "$1: "));
  assert.deepEqual(named(s, 0), ["Paused: no key", "Waiting: 90% is used", "Waiting: a new sign-in"]);
  assert.deepEqual(named({ ...s, paused: null }, 2), ["Waiting: 90% is used"]);
  assert.equal(held({ ...s, paused: null }, at(51)), null);
});

test("of several reports the longest wait counts, and at once when any says so", () => {
  const five = planStop(usage(0.96, 0.2)), week = planStop(usage(0.2, 0.9));
  for (const [a, b] of [[five, week], [week, five]]) assert.deepEqual(longest(a, b), { ...five, until: week.until });
  assert.deepEqual([longest(null, week), longest(week, null), longest(null, null)], [week, week, null]);
});

test("only the plan is the plan", () => {
  const says = (x) => signInOf(JSON.stringify(x));
  assert.equal(says({ loggedIn: true, authMethod: "claude.ai", configDirectory: "/x" }), "plan");
  for (const authMethod of ["api_key", "api_key_helper", "oauth_token", "third_party", "something new"]) assert.equal(says({ loggedIn: true, authMethod }), "other", authMethod);
  assert.equal(says({ loggedIn: false, authMethod: "none" }), "out");
  for (const x of ["", "Signed in", "null", "{}", '{"loggedIn":true}']) assert.equal(signInOf(x), "unknown", x);
});

test("it knows an ended sign-in from other failures", () => {
  for (const why of ["Not logged in · Please run /login", 'API Error: 401 {"type":"error","error":{"type":"authentication_error","message":"OAuth token has expired."}}', "Invalid authentication credentials"]) assert.ok(needsSignIn(why), why);
  for (const why of [undefined, "", "it took longer than 25 minutes", "Claude Code could not reach OpenStudy's tools", "OpenStudy answered 401"]) assert.ok(!needsSignIn(why), why);
});

test("it uses the key Claude Code already has", () => {
  const cfg = (a) => JSON.stringify({ mcpServers: { openstudy: { url: "https://openstudy.test/api/remember", headers: { Authorization: a } } } });
  assert.deepEqual(connection(cfg("Bearer osr_abc")), { key: "osr_abc", origin: "https://openstudy.test" });
  assert.equal(connection(cfg("Bearer other")), null);
  assert.equal(connection("{}"), null);
});

// The whole job, with a stand-in for OpenStudy and one for Claude Code. Nothing here starts the real one, and what
// the writer has to say goes to a file.
const dirs = [];
after(() => dirs.forEach((d) => rmSync(d, { recursive: true, force: true })));
const read = (file) => { try { return readFileSync(file, "utf8"); } catch { return ""; } };
const lines = (file) => read(file).split("\n").filter(Boolean);

const PLAN = `{ loggedIn: true, authMethod: "claude.ai" }`;
const KEY = `{ loggedIn: true, authMethod: "api_key" }`;

/**
 * A home folder with a stand-in for Claude Code. `auth` is what it says about its sign-in and `claude` what it does
 * when it is started, as code: `n` is how often that was asked of it before, `note(x)` tells the test something.
 */
function standIn({ auth = PLAN, claude, origin = "" }) {
  const home = mkdtempSync(join(tmpdir(), "os-writer-"));
  dirs.push(home);
  const fake = join(home, "claude"), dir = join(home, "data");
  writeFileSync(fake, `#!${process.execPath}
const fs = require("node:fs");
const say = (x) => console.log(typeof x === "string" ? x : JSON.stringify(x));
const note = (x) => fs.appendFileSync("${home}/notes", JSON.stringify(x) + "\\n");
const statePath = "${dir}/state.json", state = () => JSON.parse(fs.readFileSync(statePath, "utf8"));
const count = (what) => { const f = "${home}/" + what; let n = 0; try { n = Number(fs.readFileSync(f, "utf8")); } catch {} fs.writeFileSync(f, String(n + 1)); return n; };
const args = process.argv.slice(2);
const mine = { args, key: process.env.OPENSTUDY_KEY, env: Object.keys(process.env) };
if (args[0] === "auth") { const n = count("asked"); say(${auth}); process.exit(0); }
const n = count("started");
let input = ""; process.stdin.on("data", (d) => (input += d)).on("end", async () => {
const set = /id (\\S+)\\./.exec(input)?.[1];
const wrote = (now = { unread: 0 }) => fetch("${origin}/wrote?set=" + set + "&now=" + encodeURIComponent(JSON.stringify(now)), { headers: { "x-args": JSON.stringify(mine) } });
${claude}
});`);
  chmodSync(fake, 0o755);
  mkdirSync(dir);
  // A PATH and a home without the real Claude Code: no test can start it, not even by mistake.
  const env = { PATH: "/usr/bin:/bin", HOME: home, ANTHROPIC_API_KEY: "must-not-pass", OPENSTUDY_WRITER_DIR: dir, OPENSTUDY_CLAUDE: fake, OPENSTUDY_WRITER_SAY: join(home, "said") };
  const run = (args, more) => new Promise((ok) => execFile(process.execPath, args, { env: { ...env, ...more } }, (e, out, err) => ok({ code: e ? e.code : 0, out: out + err })));
  return { home, dir, run, started: () => Number(read(join(home, "started")) || 0), notes: () => lines(join(home, "notes")).map((l) => JSON.parse(l)) };
}

/**
 * `checks`: how often it is started, or what with each time; `together`: all at once. `status`: what OpenStudy answers
 * its nth question with. `before(dir)`: puts something in its folder first.
 */
async function job({ sets, claude, checks = 1, together, status = () => 200, auth, minutes, before }) {
  const asked = [], writes = [];
  const server = createServer((req, res) => {
    const url = new URL(req.url, "http://x");
    if (url.pathname === "/wrote") { writes.push(req.headers["x-args"]); Object.assign(sets.find((q) => q.id === url.searchParams.get("set")) ?? {}, JSON.parse(url.searchParams.get("now"))); return res.end(); }
    res.statusCode = status(asked.length);
    asked.push([url.search, req.headers.authorization]);
    res.setHeader("content-type", "application/json");
    res.end(JSON.stringify({ version: "v7", sets: url.searchParams.get("since") === "v7" ? [] : sets.filter((x) => x.unread) }));
  });
  await new Promise((ok) => server.listen(0, "127.0.0.1", ok));
  const origin = `http://127.0.0.1:${server.address().port}`;
  const { home, dir, run, started, notes } = standIn({ auth, claude, origin });
  writeFileSync(join(home, ".claude.json"), JSON.stringify({ mcpServers: { openstudy: { url: `${origin}/api/remember`, headers: { Authorization: "Bearer osr_test" } } } }));
  const writer = async (...more) => (await run([join(import.meta.dirname, "writer.mjs"), ...more], minutes ? { OPENSTUDY_WRITER_MINUTES: String(minutes) } : {})).out;
  before?.(dir);
  let out = "";
  const all = Array.isArray(checks) ? checks : Array(checks).fill([]);
  if (together) await Promise.all(all.map((more) => writer(...more)));
  else for (const more of all) out += await writer(...more);
  out += await writer("--status");
  server.close();
  return {
    said: lines(join(home, "said")), asked, writes: writes.map((w) => JSON.parse(w)), started: started(), notes: notes(), out,
    state: JSON.parse(read(join(dir, "state.json")) || "{}"), runs: lines(join(dir, "runs.jsonl")).map((l) => JSON.parse(l)),
    locked: existsSync(join(dir, "lock")),
  };
}
const tools = (status) => `say({ type: "system", subtype: "init", apiKeySource: "none", mcp_servers: [{ name: "openstudy", status: "${status}" }] });`;
/** It asks for the pages; `failed` when OpenStudy did not answer. As Claude Code writes it (seen on 26 December 2026). */
const reads = (failed, id = "set") => `say({ type: "assistant", message: { content: [{ type: "text", text: "First the pages." }, { type: "tool_use", id: "t-" + ${id}, name: "mcp__openstudy__read_pages", input: { setId: ${id} } }] } }); say({ type: "user", message: { content: [{ type: "tool_result", tool_use_id: "t-" + ${id}, content: "..."${failed ? ", is_error: true" : ""} }] } });`;
const init = `${tools("connected")} ${reads()}`;
const report = (info) => `say({ type: "rate_limit_event", rate_limit_info: ${JSON.stringify(info)} });`;
const soon = Math.round(Date.now() / 1000) + 7200, later = soon + 3 * 86_400;
/** What it keeps of a report that 90% of the week is used. */
const WEEKLY = { until: iso(later), why: "90% of the plan's limit is used" };
const windows = (five, seven, more) => ({ status: "allowed", isUsingOverage: false, unifiedWindows: { five_hour: { utilization: five, resetsAt: soon }, seven_day: { utilization: seven, resetsAt: later } }, ...more });
const result = `say({ type: "result", subtype: "success", is_error: false, result: "4 ideas, 20 questions, 1 connection", num_turns: 6, usage: { output_tokens: 900 } });`;
const good = `${init} await wrote(); ${report(windows(0.2, 0.4))} ${result}`;
const nothing = `${init} say({ type: "result", subtype: "success", is_error: false, result: "I could not." });`;
const forever = `setInterval(() => {}, 1000);`;

test("it writes every waiting set once, then asks only whether anything is new", async () => {
  const r = await job({ sets: [{ ...set }, { id: "s2", title: "On Liberty", unread: 3 }], claude: good, checks: 3 });
  assert.deepEqual(r.runs.map((x) => [x.set, x.ok, x.left]), [["The Red Mirror", true, 0], ["On Liberty", true, 0]]);
  assert.equal(r.state.version, "v7");
  assert.equal(r.asked.at(-1)[0], "?since=v7");
  assert.equal(r.asked[0][1], "Bearer osr_test");
  assert.match(r.out, /The Red Mirror: 9 of 9 pages written in \d+ s. 4 ideas, 20 questions, 1 connection/);
  assert.match(r.out, /Runs today: 2 of at most 20/);
  const { args, key, env } = r.writes[0];
  assert.equal(key, "osr_test");
  assert.ok(!env.includes("ANTHROPIC_API_KEY"), "a paid key never reaches it");
  assert.ok(!args.join(" ").includes("osr_test"), "the key is not in the list of processes");
  assert.equal(args[args.indexOf("--tools") + 1], "WebSearch,WebFetch");
  assert.equal(args[args.indexOf("--max-budget-usd") + 1], String(LIMITS.listPricePerRun));
  assert.ok(!/Bash|Read,|Edit|remember|forget|WebFetch,|WebFetch$/.test(args[args.indexOf("--allowedTools") + 1].replace("mcp__openstudy__read_pages", "")));
});

test("no pages, no model", async () => {
  const r = await job({ sets: [], claude: good, checks: 2 });
  assert.deepEqual([r.runs.length, r.started, r.state.version], [0, 0, "v7"]);
});

test("a set it cannot write is tried twice and then left alone", async () => {
  const r = await job({ sets: [{ ...set }], claude: nothing, checks: 4 });
  assert.equal(r.runs.length, 2);
  assert.equal(r.runs[0].ok, false);
  assert.equal(r.state.paused, null);
  assert.equal(r.state.version, "v7");
});

test("a run that never got the pages is no try against them: the next check goes on, and three in a row pause it", async () => {
  const cut = `${tools("failed")} ${forever}`;
  const r = await job({ sets: [{ ...set }], claude: `if (n === 0) { ${cut} } else if (n === 1) { ${tools("connected")} ${reads(true)} ${reads(false, '"another"')} ${result} } else { ${good} }`, checks: 3, minutes: 1 });
  assert.deepEqual(r.runs.map((x) => [x.ok, x.why]), [[false, "Claude Code could not reach OpenStudy's tools"], [false, "Claude Code did not get the pages from OpenStudy"], [true, undefined]]);
  assert.deepEqual([r.started, r.state.tries, r.state.failsInARow, r.said], [3, {}, 0, []]);
  const gone = await job({ sets: [{ ...set }], claude: cut, checks: 5, minutes: 1 });
  assert.deepEqual([gone.started, gone.state.tries, gone.said], [3, {}, ["Paused: 3 runs in a row wrote nothing. The last one: Claude Code could not reach OpenStudy's tools"]]);
});

test("a page that took the place of one it could not write from is tried", async () => {
  const sets = [{ ...set, unread: 1, fingerprint: "aa" }];
  const before = await job({ sets, claude: `${init} if (n === 1) await wrote({ unread: 1, fingerprint: "bb" }); if (n === 2) await wrote(); ${result}`, checks: 1 });
  // The first run wrote nothing, the page was replaced during the second, and the third wrote the new one.
  assert.deepEqual(before.runs.map((x) => [x.ok, x.left]), [[false, 1], [true, 1], [true, 0]]);
  assert.match(before.out, /its pages changed meanwhile, 1 unread now/);
  assert.deepEqual([before.state.tries, before.state.failsInARow], [{}, 0]);
});

test("the plan's limit stops it without counting against the pages", async () => {
  const full = await job({ sets: [{ ...set }], claude: `${init} ${report({ status: "rejected", resetsAt: soon })} ${forever}`, checks: 2 });
  assert.equal(full.runs.length, 1);
  assert.deepEqual([full.state.tries, full.state.failsInARow, full.state.version], [{}, 0, null]);
  assert.match(full.out, /Waiting until .*the plan's limit is reached/);
});

test("at 95% it stops in the middle of a set, uncounted", async () => {
  const r = await job({ sets: [{ ...set }], claude: `${init} ${report(windows(0.95, 0.4))} ${forever}`, checks: 2, minutes: 1 });
  assert.deepEqual([r.started, r.runs[0].why, r.state.tries, r.state.failsInARow], [1, "95% of the plan's limit is used", {}, 0]);
  assert.equal(r.state.plan.until, iso(soon));
});

test("at 85% it finishes its set, leaves the next one, and waits for the longest of the resets it heard of", async () => {
  // The week is reported once; what comes after it says nothing about it.
  const reports = [windows(0.86, 0.2), windows(0.1, 0.9), { status: "allowed", utilization: 0.88, resetsAt: soon }].map(report).join(" ");
  const r = await job({ sets: [{ ...set }, { id: "s2", title: "On Liberty", unread: 3 }], claude: `${init} ${reports} await wrote(); ${result}`, checks: 2 });
  assert.deepEqual([r.runs.map((x) => [x.set, x.ok]), r.state.plan], [[["The Red Mirror", true]], WEEKLY]);
});

test("the wait for the plan stays until it is over: an ended sign-in does not shorten it, and --resume clears the rest only", async () => {
  // A run that goes on to its end past 85% and writes nothing did fail to write.
  const nearly = `${init} ${report(windows(0.2, 0.9))}`;
  const empty = await job({ sets: [{ ...set }], claude: `${nearly} ${result}` });
  assert.deepEqual([empty.started, empty.state.plan, empty.state.tries], [1, WEEKLY, { s1: { pages: "9", times: 1 } }]);
  const again = await job({ sets: [{ ...set }], claude: `${nearly} ${result}`, checks: [[], ["--resume"], []] });
  assert.deepEqual([again.started, again.state.plan, again.state.tries, again.state.failsInARow], [1, WEEKLY, {}, 0]);
  assert.match(again.out, /Waiting until .*90% of the plan's limit is used/);
  const out = await job({ sets: [{ ...set }], claude: `${nearly} say({ type: "result", subtype: "success", is_error: true, result: "Not logged in · Please run /login" }); process.exitCode = 1;`, checks: [[], ["--resume"], []] });
  assert.deepEqual([out.started, out.state.plan], [1, WEEKLY]);
  const both = await job({ sets: [{ ...set }], claude: `${nearly} say({ type: "result", subtype: "success", is_error: true, result: "Not logged in · Please run /login" }); process.exitCode = 1;` });
  assert.match(both.out, /Waiting until .*90% of the plan's limit is used\nWaiting until .*Claude Code needs a new sign-in/);
});

test("a wait for the plan is kept from the moment it is known, and one that try.mjs learned of meanwhile holds too", async () => {
  // The first is cut off after it was told; in the second, somebody runs try.mjs while it writes.
  const cut = await job({ sets: [{ ...set }], claude: `${init} ${report(windows(0.2, 0.9))} for (let i = 0; i < 200 && !state().plan; i++) await new Promise((ok) => setTimeout(ok, 20)); process.kill(process.ppid, "SIGKILL"); process.exit();`, checks: 2 });
  assert.deepEqual([cut.started, cut.state.plan], [1, WEEKLY]);
  const r = await job({ sets: [{ ...set }, { id: "s2", title: "On Liberty", unread: 3 }], claude: `${init} fs.writeFileSync(statePath, JSON.stringify({ ...state(), plan: ${JSON.stringify(WEEKLY)} })); await wrote(); ${result}`, checks: 2 });
  assert.deepEqual([r.runs.map((x) => [x.set, x.ok]), r.state.plan, r.state.runs], [[["The Red Mirror", true]], WEEKLY, 1]);
});

test("a wait that is over by the end of a run holds nothing up", async () => {
  const past = { status: "allowed", utilization: 0.9, resetsAt: Math.round(Date.now() / 1000) - 60 };
  const r = await job({ sets: [{ ...set }, { id: "s2", title: "On Liberty", unread: 3 }], claude: `${init} ${report(past)} await wrote(); ${result}` });
  assert.deepEqual([r.runs.length, held(r.state, new Date())], [2, null]);
});

test("signed in with anything but the plan it starts nothing, says so once, and goes on after --resume", async () => {
  const r = await job({ sets: [{ ...set }], claude: good, checks: [[], [], ["--status"]], auth: KEY });
  assert.deepEqual([r.started, r.runs.length, r.said.length, r.state.runs, r.state.tries], [0, 0, 1, 0, {}]);
  assert.match(r.said[0], /^Paused: .*not signed in to the Claude plan.*cost money.*start this again with install\.sh\.$/);
  assert.match(r.out, /Paused: .*cost money/);
  const again = await job({ sets: [{ ...set }], claude: good, checks: [[], ["--resume"], []], auth: `n ? ${PLAN} : ${KEY}` });
  assert.deepEqual([again.said.length, again.runs.map((x) => x.ok), again.state.paused], [1, [true], null]);
});

test("a paid key found once it runs does the same, and counts no try", async () => {
  const r = await job({ sets: [{ ...set }], claude: `say({ type: "system", subtype: "init", apiKeySource: "ANTHROPIC_API_KEY" }); ${forever}`, checks: 3, minutes: 1 });
  assert.deepEqual([r.started, r.runs.length, r.state.tries, r.state.failsInARow, r.said.length], [1, 1, {}, 0, 1]);
  assert.match(r.runs[0].why, /cost money/);
  assert.match(r.state.paused.why, /cost money/);
});

test("when Claude Code does not say how it is signed in nothing starts; it says so once, and goes on by itself", async () => {
  const r = await job({ sets: [{ ...set }], claude: good, checks: 5, auth: `n < 4 ? "Segmentation fault" : ${PLAN}` });
  assert.equal(r.said.length, 1);
  assert.match(r.said[0], /^New pages wait for their lessons: Claude Code/);
  assert.deepEqual([r.started, r.state.unsure, r.state.paused], [1, 0, null]);
  const still = await job({ sets: [{ ...set }], claude: good, checks: 2, auth: `{}` });
  assert.deepEqual([still.started, still.said, still.state.version], [0, [], null]);
  assert.match(still.out, /Last check: .*did not say how it is signed in/);
});

test("without a sign-in it says so once, runs nothing, and goes on by itself afterwards", async () => {
  const r = await job({ sets: [{ ...set }], claude: good, checks: 4, auth: `n >= 3 ? ${PLAN} : { loggedIn: false, authMethod: "none" }` });
  assert.deepEqual(r.said, ["New pages wait for their lessons until you sign in to Claude Code on this Mac again."]);
  assert.deepEqual([r.runs.length, r.runs[0].ok, r.state.signedOut, r.state.tries], [1, true, null, {}]);
  const still = await job({ sets: [{ ...set }], claude: good, checks: 2, auth: `{ loggedIn: false }` });
  assert.deepEqual([still.runs.length, still.state.version], [0, null]);
  assert.match(still.out, /Waiting since .*until you sign in to Claude Code/);
});

test("a sign-in that ends in the middle does not count against the pages", async () => {
  const r = await job({ sets: [{ ...set }], claude: `${init} say({ type: "result", subtype: "success", is_error: true, result: "Not logged in · Please run /login" }); process.exitCode = 1;`, checks: 3 });
  assert.deepEqual([r.runs.length, r.state.tries, r.state.failsInARow, r.said.length], [1, {}, 0, 1]);
  assert.match(r.out, /Waiting until .*Claude Code needs a new sign-in/);
});

test("offline or without permission it only notes it and asks again later", async () => {
  const r = await job({ sets: [{ ...set }], claude: good, status: () => 403, checks: 2 });
  assert.deepEqual([r.runs.length, r.asked.length, r.state.paused, r.state.lastError], [0, 2, null, "OpenStudy answered 403"]);
});

test("when OpenStudy cannot be asked after a run, nobody knows what came of it: no try, and it asks again", async () => {
  // Every other question fails: the one before a run is answered, the one after it is not.
  const r = await job({ sets: [{ ...set }], claude: `${init} ${result}`, status: (n) => (n % 2 ? 503 : 200), checks: 2 });
  assert.deepEqual(r.runs.map((x) => [x.ok, x.left, x.why]), [[null, null, "OpenStudy answered 503"], [null, null, "OpenStudy answered 503"]]);
  assert.deepEqual([r.started, r.state.tries, r.state.failsInARow, r.state.version, r.state.runs], [2, {}, 0, null, 2]);
  // Without ?since, so its pages are found again.
  assert.deepEqual(r.asked.map(([q]) => q), ["", "", "", ""]);
  assert.match(r.out, /The Red Mirror: it is not known what was written. OpenStudy answered 503/);
  // What earlier runs came to stays as it was: one that wrote nothing still counts.
  const before = await job({ sets: [{ ...set }], claude: nothing, status: (n) => (n === 2 ? 503 : 200) });
  assert.deepEqual([before.started, before.state.tries, before.state.failsInARow], [2, { s1: { pages: "9", times: 1 } }, 1]);
  // The pages were written after all: the next check sees it and runs nothing.
  const written = await job({ sets: [{ ...set }], claude: `${init} await wrote(); ${result}`, status: (n) => (n === 1 ? 503 : 200), checks: 2 });
  assert.deepEqual([written.started, written.state.version, written.state.tries], [1, "v7", {}]);
});

test("a run counts for the day from the moment it starts, also when the Mac stops in the middle", async () => {
  const r = await job({ sets: [{ ...set }], claude: `if (!n) { note(state()); process.kill(process.ppid, "SIGKILL"); process.exit(); } ${good}`, checks: 2 });
  const { runs, running } = r.notes[0];
  assert.deepEqual([runs, running.set], [1, "The Red Mirror"]);
  assert.deepEqual([r.state.runs, r.state.running, r.state.tries], [2, null, {}]);
  assert.deepEqual(r.runs.map((x) => [x.set, x.ok]), [["The Red Mirror", null], ["The Red Mirror", true]]);
  assert.match(r.runs[0].why, /stopped in the middle/);
});

test("a run that takes too long is stopped and counts as a try", async () => {
  const r = await job({ sets: [{ ...set }], claude: `${init} ${forever}`, minutes: 0.01 });
  assert.deepEqual(r.runs.map((x) => [x.ok, x.why]), Array(2).fill([false, "it took longer than 0.01 minutes"]));
});

test("one at a time: the lock has its owner's number in it, and one nobody can read counts as held for a minute", async () => {
  const sets = () => [{ ...set }];
  const r = await job({ sets: sets(), claude: `note([fs.readFileSync(statePath.replace("state.json", "lock"), "utf8"), process.ppid]); ${good}` });
  assert.deepEqual([r.notes, r.runs.map((x) => x.ok), r.locked], [[[String(r.notes[0][1]), r.notes[0][1]]], [true], false]);
  // Made this moment, and its maker has not said yet who it is.
  const lock = (text, minutes = 0) => (dir) => { writeFileSync(join(dir, "lock"), text); const at = Date.now() / 1000 - minutes * 60; utimesSync(join(dir, "lock"), at, at); };
  for (const before of [lock(""), (dir) => mkdirSync(join(dir, "lock")), lock(String(process.pid)), lock(String(process.pid), 600)]) {
    const held = await job({ sets: sets(), claude: good, before });
    assert.deepEqual([held.started, held.asked.length, held.locked], [0, 0, true]);
  }
  // Nobody knows whose it is and it is old, or its owner is gone.
  const gone = await new Promise((ok) => { const c = execFile("/usr/bin/true", () => ok(String(c.pid))); });
  for (const before of [lock("", 2), lock(gone), (dir) => { mkdirSync(join(dir, "lock")); const at = Date.now() / 1000 - 120; utimesSync(join(dir, "lock"), at, at); }]) {
    const taken = await job({ sets: sets(), claude: good, before });
    assert.deepEqual([taken.runs.map((x) => x.ok), taken.locked], [[true], false]);
  }
  // Several that all find it abandoned: still one at a time.
  const busy = `note("in"); await new Promise((ok) => setTimeout(ok, 300)); note("out"); ${good}`;
  const many = await job({ sets: [{ ...set }, { id: "s2", title: "On Liberty", unread: 3 }], claude: busy, checks: 4, together: true, before: lock(gone) });
  assert.deepEqual([many.notes, many.locked], [["in", "out", "in", "out"], false]);
});

// try.mjs, with the same stand-in.
async function tryOut({ claude, auth, minutes, state, lock }) {
  const { home, dir, run, started, notes } = standIn({ auth, claude });
  if (lock) writeFileSync(join(dir, "lock"), lock);
  if (state) writeFileSync(join(dir, "state.json"), JSON.stringify(state));
  const pages = join(home, "pages.json"), lessons = join(home, "lessons.json");
  writeFileSync(pages, JSON.stringify({ title: "On Liberty", author: "John Stuart Mill", pages: ["Whoever silences an opinion robs the human race."] }));
  const here = (f) => join(import.meta.dirname, f);
  const r = await run(["--import", pathToFileURL(here("ts-hook.mjs")).href, here("try.mjs"), pages, lessons], minutes ? { OPENSTUDY_WRITER_MINUTES: String(minutes) } : {});
  return { ...r, started: started(), notes: notes(), lessons: read(lessons), said: lines(join(home, "said")), state: JSON.parse(read(join(dir, "state.json")) || "{}"), locked: read(join(dir, "lock")) };
}

test("trying the guide runs like the writer: on the plan, with the same limits, and shows nothing on the screen", async () => {
  const body = { setId: "set", pageIds: ["p1"], themes: [{ title: "Silencing", idea: "", teach: "", questions: [] }] };
  const r = await tryOut({ claude: `note(mine); ${init} say({ type: "result", subtype: "success", is_error: false, result: "Here it is: " + ${JSON.stringify(JSON.stringify(body))}, usage: { output_tokens: 900 } });` });
  assert.equal(r.code, 0, r.out);
  assert.match(r.out, /1 themes, 0 questions, \d+ s, 900 tokens written, \d+ problems/);
  assert.deepEqual(JSON.parse(r.lessons), body);
  const [{ args, env }] = r.notes;
  assert.ok(!env.includes("ANTHROPIC_API_KEY"), "a paid key never reaches it");
  const value = (flag) => args[args.indexOf(flag) + 1];
  assert.equal(value("--max-budget-usd"), String(LIMITS.listPricePerRun));
  assert.equal(value("--setting-sources"), "");
  assert.equal(value("--permission-prompts"), "none");
  assert.match(value("--allowedTools"), /^WebSearch,WebFetch\(domain:/);
  assert.ok(!/WebFetch,|WebFetch$|mcp__/.test(value("--allowedTools")));
  assert.deepEqual(r.said, []);
});

test("trying the guide starts nothing without the plan, and never waits for ever", async () => {
  for (const auth of [KEY, `{ loggedIn: false }`, `"?"`]) {
    const r = await tryOut({ claude: good, auth });
    assert.deepEqual([r.code, r.started, r.lessons], [1, 0, ""], r.out);
    assert.match(r.out, /plan/);
  }
  const slow = await tryOut({ claude: `${init} ${forever}`, minutes: 0.01 });
  assert.deepEqual([slow.code, slow.lessons], [1, ""]);
  assert.match(slow.out, /it took longer than 0.01 minutes/);
  const paid = await tryOut({ claude: `say({ type: "system", subtype: "init", apiKeySource: "/login managed key" }); ${forever}`, minutes: 1 });
  assert.equal(paid.code, 1);
  assert.match(paid.out, /cost money/);
});

test("trying the guide keeps to the plan's wait and tells the writer of one, but not to its day or its pause", async () => {
  const waits = await tryOut({ claude: good, state: { ...fresh(), plan: WEEKLY } });
  assert.deepEqual([waits.code, waits.started], [1, 0]);
  assert.match(waits.out, /^Nothing was started\. Waiting until .*90% of the plan's limit is used/);
  assert.equal(waits.locked, "");
  // One at a time, whoever starts it.
  const busy = await tryOut({ claude: good, lock: String(process.pid) });
  assert.deepEqual([busy.code, busy.started, busy.locked], [1, 0, String(process.pid)]);
  assert.match(busy.out, /^Nothing was started\. The writer is at work/);
  // A person starts it: twenty sets today or a pause do not stop it, and it changes neither.
  const before = { ...fresh(), day: "2026-12-26", runs: LIMITS.runsPerDay, paused: { at: iso(FIVE), why: "3 runs in a row wrote nothing" }, plan: { until: iso(FIVE - 864_000), why: "over" } };
  const lessons = `say({ type: "result", subtype: "success", is_error: false, result: '{"setId":"set","pageIds":["p1"],"themes":[]}' });`;
  const r = await tryOut({ claude: `${init} ${report(windows(0.2, 0.9))} ${lessons}`, state: before });
  assert.equal(r.code, 0, r.out);
  assert.deepEqual([r.started, r.state, r.locked], [1, { ...before, plan: WEEKLY }, ""]);
  assert.match(held(r.state, new Date()), /90% of the plan's limit is used/);
});
