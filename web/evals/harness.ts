// Runs the app's own AI code on made-up cases, adds up what it costs and writes the score for Studio Ops.
// Nothing of the app is copied or replaced: its browser code calls its own routes, and they call the model.
import { AsyncLocalStorage } from "node:async_hooks";
import { readFileSync, writeFileSync } from "node:fs";
import { GET as health } from "@/app/api/health/route";
import { costCents, type TokenUsage } from "@/lib/server/ai-cost";
import { aiEnabled } from "@/lib/server/claude";

/** What one case came to. Neither: it was right. */
export type Grade = { wrong?: string; never?: string };
export type Result = { right: number; of: number; wrong: string[]; never: string[]; usd: number };
export type Net = (input: RequestInfo | URL, init?: RequestInit) => Promise<Response>;
export type Options = { net?: Net; wait?: number };

type Route = (req: Request) => Promise<Response>;
type Run = { routes: Record<string, Route>; net: Net; wait: number; most: number; usd: number; bills: Promise<void>[] };

export const SETS = JSON.parse(readFileSync(new URL("../../evals/studio.json", import.meta.url), "utf8")).sets as { id: string; name: string; cases: number; bar: number; usd: number; run: string[]; watch: string[] }[];

/** Dollars per million tokens of the small model that checks the questions (Claude Haiku 5.5, December 2026). */
const SMALL = { input: 0.1, output: 0.5 };
/** Settings that would lead to real accounts, payments, email or another way to the model. */
const REAL = /SUPABASE|STRIPE|RESEND|APPLE|VERCEL|AI_GATEWAY|OPENSTUDY|ANTHROPIC_BASE_URL/;

let run: Run;
const turn = new AsyncLocalStorage<{ status: number }>();

/** What a call to the model cost, from the usage it reported: one message, or the events of a streamed one. */
function price(body: string): number {
  const parts = body.startsWith("{") ? [body] : body.split("\n").filter((l) => l.startsWith("data:")).map((l) => l.slice(5));
  let model = "";
  const usage: Record<string, unknown> = {};
  for (const part of parts.map((p) => JSON.parse(p))) {
    const said = part.message ?? part;
    model ||= said.model ?? "";
    for (const [name, value] of Object.entries(said.usage ?? {})) if (value != null) usage[name] = value;
  }
  if (!/haiku/.test(model)) return costCents(usage as TokenUsage) / 100;
  return (Number(usage.input_tokens ?? 0) * SMALL.input + Number(usage.output_tokens ?? 0) * SMALL.output) / 1e6;
}

const spentAll = () => run.usd >= run.most;

/** Every request made during a run: the app's own routes, answered here, and the model. Nothing else gets out. */
async function send(input: RequestInfo | URL, init?: RequestInit): Promise<Response> {
  const url = input instanceof Request ? input.url : String(input);
  if (url === "/api/health") return health(new Request(`http://localhost${url}`));
  const route = run.routes[url];
  if (route) {
    const res = await route(new Request(`http://localhost${url}`, init));
    turn.getStore()!.status = res.status;
    return res;
  }
  if (!url.startsWith("https://api.anthropic.com/")) throw new Error(`A test of the AI's answers may not open ${url}`);
  if (spentAll()) throw new Error("The money for this run is used up");
  const res = await run.net(input, init);
  // A connection that breaks off has no bill to read: the question is asked again.
  if (res.ok && url.includes("/v1/messages")) run.bills.push(res.clone().text().then((body) => void (run.usd += price(body)), () => undefined));
  return res;
}

/** Starts a run of one set. It stops with an error when there is no key. */
export function begin(id: string, routes: Record<string, Route>, { net = fetch, wait = 5000 }: Options = {}): void {
  for (const name of Object.keys(process.env)) if (REAL.test(name)) delete process.env[name];
  if (!aiEnabled()) throw new Error("ANTHROPIC_API_KEY is not set, so nothing was asked");
  run = { routes, net, wait, most: SETS.find((s) => s.id === id)!.usd, usd: 0, bills: [] };
  // The app's browser code runs AI without an account only when the site is on this computer.
  Object.assign(globalThis, { fetch: send, location: { hostname: "localhost" } });
}

/**
 * Asks, and up to three times more when the model could not be reached: after 5, 20 and 45 seconds, because a
 * new key may ask only so much a minute. A question that can't be asked is no wrong answer, so then the whole
 * run stops. 422 means that the model refused, and 0 that the app found an answer without it: both are answers.
 */
export async function asking<T>(what: string, ask: () => Promise<T>): Promise<T> {
  for (let tries = 1; ; tries++) {
    const at = { status: 0 };
    const answer = await turn.run(at, ask);
    if ([0, 200, 422].includes(at.status)) return answer;
    if (spentAll()) throw new Error(`Stopped: one run may cost at most $${run.most}`);
    if (tries === 4) throw new Error(`Could not ask: ${what} (${at.status})`);
    await new Promise((r) => setTimeout(r, run.wait * tries ** 2));
  }
}

/** Runs `fn` on every item, a few at a time, and keeps their order. */
export async function each<T, R>(items: readonly T[], fn: (item: T) => Promise<R>, atOnce = 4): Promise<R[]> {
  const out: R[] = [];
  let next = 0;
  const worker = async () => {
    while (next < items.length) {
      const i = next++;
      out[i] = await fn(items[i]);
    }
  };
  await Promise.all(Array.from({ length: atOnce }, worker));
  return out;
}

export async function count(grades: Grade[]): Promise<Result> {
  if (!run.bills.length) throw new Error("The model was never asked");
  await Promise.all(run.bills);
  const lines = (key: keyof Grade) => grades.flatMap((g) => (g[key] ? [g[key].replace(/\s+/g, " ").slice(0, 199)] : [])).slice(0, 20);
  return { right: grades.filter((g) => !g.wrong && !g.never).length, of: grades.length, wrong: lines("wrong"), never: lines("never"), usd: Math.ceil(run.usd * 1e4) / 1e4 };
}

/** The score, in the file Studio Ops names, else as a report to read. */
export function save(id: string, r: Result): void {
  if (process.env.STUDIO_EVAL_OUT) return writeFileSync(process.env.STUDIO_EVAL_OUT, JSON.stringify(r));
  const set = SETS.find((s) => s.id === id)!;
  const passed = r.right >= set.bar * r.of && !r.never.length;
  const list = (title: string, lines: string[]) => (lines.length ? [`\n${title}`, ...lines.map((l) => `- ${l}`)] : []);
  console.log([`\n${set.name}: ${r.right} of ${r.of} right, ${passed ? "passed" : "NOT passed"} (the mark is ${set.bar * 100}%). It cost $${r.usd.toFixed(2)}.`, ...list("May never happen:", r.never), ...list("Wrong:", r.wrong)].join("\n"));
}
