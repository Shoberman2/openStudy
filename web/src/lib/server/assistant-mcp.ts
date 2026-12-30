import "server-only";
// The MCP an assistant connects to (spec 43, 51, 54), the same at /mcp and /api/remember. `remember` and
// `forget` save facts to Looked Up and take them back, and never say what is saved. The study tools read
// the learner's pages and write lessons from them, only with the permission to do so (`study`).
//
// Auth: Authorization: Bearer, either the account's assistant key (Profile), which always may save facts
// and may study once its owner turned that on, or an access token from signing in (`oauth.ts`), which may
// do what its owner allowed on the consent page.
import type { AuthInfo, McpServer } from "@modelcontextprotocol/server";
import { createMcpHandler, getPublicOrigin } from "mcp-handler";
import { z } from "zod";
import { ASSISTANT_INSTRUCTIONS, cleanFact, cleanQuestion, DAILY_MAX, FORGET_DESCRIPTION, FORGET_REPLY, LIMITS, TOOL_DESCRIPTION } from "@/engine/remember";
import { ANSWER_DESCRIPTION, LESSONS_DESCRIPTION, LIBRARY_DESCRIPTION, LINKS_DESCRIPTION, MORE_DESCRIPTION, PAGES_DESCRIPTION, QUIZ_DESCRIPTION, STUDY_INSTRUCTIONS } from "@/engine/study-guide";
import { FORMS } from "@/engine/study-quality";
import type { LessonsBody, MoreBody } from "@/engine/study";
import { accessFor, type Access } from "./assistant-access";
import { billingEnabled } from "./billing";
import { preflight, readText, withCors } from "./http";
import { SITE } from "./mail";
import { signInChallenge, type McpPath, type Scope } from "./oauth";
import { forgetQuestion, saveFact } from "./remember";
import { addMore, fail, linkIdeas, myLibrary, quizMe, readPages, saveAnswer, say, writeLessons, type ToolResult } from "./study-tools";

/** What a tool may be sent. The request around it can be larger, since JSON can write one letter as six. */
const INPUT_BYTES = 200 * 1024;
const REQUEST_BYTES = 1024 * 1024;

type Ctx = { http?: { authInfo?: AuthInfo } };
/** Who is calling, as `serve` checked it. */
const callerOf = (ctx: Ctx) => ctx.http?.authInfo?.extra as (Access & { origin: string; path: McpPath }) | undefined;

/** What the owner has to turn on for a tool this caller may not use yet. */
const HOW_TO_ALLOW: Record<Scope, { signIn: string; key: string }> = {
  study: {
    key: 'This assistant may not read the user\'s pages. If they want it to, they open OpenStudy, go to Profile, and under "Your assistants" turn on "Can read your pages and write lessons".',
    signIn: 'This assistant may not read the user\'s pages. If they want it to, they connect OpenStudy again and leave "Read your pages and write lessons" on.',
  },
  facts: {
    key: "This assistant may not save facts.",
    signIn: 'This assistant may not save facts. If the user wants it to, they connect OpenStudy again and leave "Save facts and questions for you" on.',
  },
};

function notAllowed(scope: Scope, caller: NonNullable<ReturnType<typeof callerOf>>): ToolResult {
  const how = HOW_TO_ALLOW[scope][caller.via];
  if (caller.via === "key") return fail(how);
  // What makes ChatGPT offer to connect again, right in the chat.
  const ask = signInChallenge(caller.origin, caller.path, { error: "insufficient_scope", description: "The user has not allowed this yet" });
  return { ...fail(how), _meta: { "mcp/www_authenticate": [ask] } };
}

/**
 * What a tool says when the database did not answer. One that writes never claims that nothing was saved: the row can
 * be there and only its answer lost. Every one of them takes the same thing twice as once, so asking again is safe.
 * Not so for `forget`: it removes whatever has that question by then, also a corrected fact saved since.
 */
const NO_ANSWER = {
  reads: "OpenStudy did not answer. Try again in a minute.",
  writes: "OpenStudy did not answer, so this may or may not have gone through. Send exactly the same again in a minute: that is safe, nothing is saved twice.",
  removes: "OpenStudy did not answer, so that fact may or may not have been removed. Send exactly the same again in a minute, unless the question was saved anew since: that would be removed too.",
};

/** A tool that runs only for a caller with this permission: the check comes first, before anything is read. */
const allowed =
  <T>(scope: Scope, does: keyof typeof NO_ANSWER, run: (userId: string, input: T) => Promise<ToolResult>) =>
  async (input: T, ctx: Ctx): Promise<ToolResult> => {
    const caller = callerOf(ctx);
    if (!caller) return fail("OpenStudy does not know which account this is.");
    if (!caller.scopes.includes(scope)) return notAllowed(scope, caller);
    try {
      return await run(caller.userId, input);
    } catch (e) {
      // The reason stays here: it can name tables, and the assistant can do nothing with it.
      console.error("assistant tool failed", (e as { code?: unknown } | null)?.code ?? (e instanceof Error ? e.name : "unknown"));
      return fail(NO_ANSWER[does]);
    }
  };

const study = <T>(does: keyof typeof NO_ANSWER, run: (userId: string, input: T) => Promise<ToolResult>) =>
  allowed("study", does, async (userId, input: T) =>
    Buffer.byteLength(JSON.stringify(input)) > INPUT_BYTES ? fail("Nothing was saved: that is more than 200 KB. Send less at a time.") : run(userId, input),
  );

/** Which permission a tool needs, in the form ChatGPT reads it. */
const needs = (scope: Scope) => ({ securitySchemes: [{ type: "oauth2", scopes: [scope] }] });
const READS = { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false };
const ADDS = { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false };

// The shapes say what goes where. How long and how good it has to be is for the gate to say, in words an
// assistant can act on, so nothing here limits a length.
const pageId = z.string().optional().describe("The id of the page it comes from");
const question = z.object({
  form: z
    .string()
    .meta({ enum: FORMS.filter((f) => f !== "connect") })
    .describe('What it asks for; "recall" is the open question'),
  question: z.string(),
  answer: z.string(),
  wrong: z.array(z.string()).optional().describe("Exactly 3 wrong answers; leave out for form recall"),
  why: z.string().optional().describe("Why the right answer is right; needed with choices"),
  hint: z.string().optional(),
  points: z.array(z.string()).optional().describe("Form recall only: the 2 to 5 things a full answer covers"),
  concept: z.string().optional().describe("What it tests, in 1 to 4 words"),
});
const more = z.object({
  title: z.string(),
  text: z.string(),
  url: z.string().describe("The https address of the page you read"),
  source: z.string().describe("Its name, such as Wikipedia"),
});
const theme = z.object({
  addTo: z.string().optional().describe("The id of a theme of this set to add questions to, instead of making a new one"),
  title: z.string().default("").describe("The idea in 2 to 6 words. Needed for a new theme"),
  idea: z.string().default("").describe("The claim in one sentence. Needed for a new theme"),
  teach: z.string().default("").describe("2 to 5 sentences that explain it. Needed for a new theme"),
  quote: z.object({ text: z.string(), pageId }).optional().describe("One sentence copied letter for letter from a page"),
  pageIds: z.array(z.string()).optional().describe("The pages this theme draws on"),
  questions: z.array(question.extend({ pageId })),
  more: z.array(more).optional().describe("What you looked up outside the pages for this theme"),
});

function registerTools(server: McpServer) {
  server.registerTool(
    "remember",
    {
      title: "Remember a fact",
      description: TOOL_DESCRIPTION,
      inputSchema: z.object({
        question: z.string().min(1).max(LIMITS.question).describe("The question, standing on its own, e.g. \"How far is the Moon from Earth?\""),
        answer: z.string().min(1).max(LIMITS.answer).describe("The shortest complete answer, e.g. \"About 238,900 miles\""),
        source: z.string().max(LIMITS.source).optional().describe("Where the answer comes from, such as a URL or a book, when there is one"),
      }),
      // "Saving the same question again does nothing."
      annotations: { ...ADDS, idempotentHint: true },
      _meta: needs("facts"),
    },
    allowed("facts", "writes", async (userId, input) => {
      const fact = cleanFact(input);
      if ("error" in fact) return fail(fact.error === "empty" ? "Nothing saved: the question and the answer are both needed." : "Nothing saved: the question, answer or source is too long.");
      const r = await saveFact(userId, fact);
      // The same answer when the question was saved before: the key never tells what is saved.
      if (r === "daily_max") return fail(`Nothing saved: ${DAILY_MAX} facts were saved in the last day, the most it takes.`);
      // With where the quiz is (spec 55). No full stop after the link: apps can take it for part of the address.
      return say(`Saved to OpenStudy's Looked Up. The user's quiz is at ${SITE}/app/practice`);
    }),
  );
  server.registerTool(
    "forget",
    {
      title: "Forget a fact",
      description: FORGET_DESCRIPTION,
      inputSchema: z.object({
        // Room for spaces and question marks the match ignores; cleanQuestion checks the length that counts.
        question: z.string().min(1).max(LIMITS.question * 2).describe("The question exactly as you saved it with remember"),
      }),
      annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: true, openWorldHint: false },
      _meta: needs("facts"),
    },
    allowed("facts", "removes", async (userId, input) => {
      const asked = cleanQuestion(input.question);
      if (!asked) return fail("Nothing removed: the question is needed.");
      await forgetQuestion(userId, asked);
      return say(FORGET_REPLY);
    }),
  );
  server.registerTool(
    "my_library",
    { title: "List study sets", description: LIBRARY_DESCRIPTION, inputSchema: z.object({}), annotations: READS, _meta: needs("study") },
    study("reads", (userId) => myLibrary(userId)),
  );
  server.registerTool(
    "read_pages",
    {
      title: "Read a set's pages",
      description: PAGES_DESCRIPTION,
      inputSchema: z.object({
        setId: z.string().describe("The set's id from my_library"),
        pageIds: z.array(z.string()).optional().describe("Only these pages, in this order, such as to check a quote. Leave out to read the set"),
        from: z.string().optional().describe("Where to go on, only as an earlier answer gave it in next"),
        all: z.boolean().optional().describe("Also the pages an assistant has read before"),
      }),
      annotations: READS,
      _meta: needs("study"),
    },
    study("reads", readPages),
  );
  server.registerTool(
    "write_lessons",
    {
      title: "Write lessons",
      description: LESSONS_DESCRIPTION,
      inputSchema: z.object({
        setId: z.string().describe("The set's id from my_library"),
        pageIds: z.array(z.string()).describe("Every page you read, used or not"),
        about: z
          .object({ text: z.string(), sources: z.array(z.object({ title: z.string(), url: z.string() })).optional() })
          .optional()
          .describe("What the book or course is, in a few sentences, with the pages you looked it up on"),
        themes: z.array(theme),
      }),
      // It takes the place of the lessons the app made from these pages by itself, unless they were finished.
      annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: true, openWorldHint: false },
      _meta: needs("study"),
    },
    study("writes", (userId, input) => writeLessons(userId, input as LessonsBody)),
  );
  server.registerTool(
    "link_ideas",
    {
      title: "Connect ideas",
      description: LINKS_DESCRIPTION,
      inputSchema: z.object({
        links: z.array(
          z.object({
            from: z.string().describe("A theme's id"),
            to: z.string().describe("The id of a theme in another set"),
            how: z.string().describe("How they meet, in one or two sentences that name both ideas"),
            kind: z.enum(["same", "cause", "contrast", "example"]).optional(),
            question: question.omit({ form: true, points: true }).optional().describe("One question that needs both ideas, with choices"),
          }),
        ),
      }),
      // Themes are connected once, so sending a connection again does nothing.
      annotations: { ...ADDS, idempotentHint: true },
      _meta: needs("study"),
    },
    study("writes", linkIdeas),
  );
  server.registerTool(
    "add_more",
    {
      title: "Add something you looked up",
      description: MORE_DESCRIPTION,
      inputSchema: z.object({ lessonId: z.string().describe("The theme's id"), items: z.array(more), questions: z.array(question).optional() }),
      annotations: { ...ADDS, idempotentHint: true },
      _meta: needs("study"),
    },
    study("writes", (userId, input) => addMore(userId, input as MoreBody)),
  );
  server.registerTool(
    "quiz_me",
    {
      title: "Get quiz questions",
      description: QUIZ_DESCRIPTION,
      inputSchema: z.object({
        setId: z.string().optional().describe("Only from this set"),
        count: z.number().optional().describe("How many, 1 to 20; 5 when left out"),
      }),
      annotations: READS,
      _meta: needs("study"),
    },
    study("reads", quizMe),
  );
  server.registerTool(
    "save_answer",
    {
      title: "Save an answer",
      description: ANSWER_DESCRIPTION,
      inputSchema: z.object({ cardId: z.string().describe("The question's cardId from quiz_me"), grade: z.enum(["good", "hard", "again"]) }),
      annotations: ADDS,
      _meta: needs("study"),
    },
    study("writes", saveAnswer),
  );
}

/** One server per set of permissions: an assistant is told only about what it may do. */
const servers = new Map<string, (req: Request) => Promise<Response>>();
function serverFor(scopes: Scope[]): (req: Request) => Promise<Response> {
  const key = scopes.join(" ");
  const known = servers.get(key);
  if (known) return known;
  const made = createMcpHandler(registerTools, {
    serverInfo: { name: "openstudy-remember", version: "1.0.0" },
    instructions: [scopes.includes("facts") && ASSISTANT_INSTRUCTIONS, scopes.includes("study") && STUDY_INSTRUCTIONS].filter(Boolean).join(" "),
    // The tools never change while an assistant is connected. Offering to announce changes made each one
    // hold a stream open until the function timed out, 300 billed seconds at a time.
    capabilities: { tools: { listChanged: false } },
  });
  servers.set(key, made);
  return made;
}

async function serve(req: Request, path: McpPath): Promise<Response> {
  if (!billingEnabled()) return Response.json({ error: "remember_off" }, { status: 503 });
  const origin = getPublicOrigin(req);
  const token = /^Bearer +(\S+)$/i.exec(req.headers.get("authorization") ?? "")?.[1];
  let access: Access | null;
  try {
    access = token ? await accessFor(token, [`${origin}${path}`]) : null;
  } catch {
    // The account server did not answer. That says nothing about the key or token, so no 401: an
    // assistant that gets one throws a good token away and asks its user to sign in again.
    return Response.json({ error: "temporarily_unavailable" }, { status: 503, headers: { "retry-after": "30" } });
  }
  if (!access) {
    const error = { error: "invalid_token", error_description: token ? "The key or token does not work here" : "No authorization provided" } as const;
    const ask = signInChallenge(origin, path, token ? { error: "invalid_token", description: error.error_description } : undefined);
    return Response.json(error, { status: 401, headers: { "www-authenticate": ask } });
  }
  const body = req.method === "POST" ? await readText(req, REQUEST_BYTES) : undefined;
  if (body === null) return Response.json({ jsonrpc: "2.0", id: null, error: { code: -32000, message: "The request is larger than 1 MB" } }, { status: 413 });
  const next = new Request(req.url, { method: req.method, headers: req.headers, body, signal: req.signal });
  next.auth = { token: token!, clientId: access.via === "key" ? "openstudy-assistant-key" : "openstudy-connection", scopes: access.scopes, extra: { ...access, origin, path } };
  return serverFor(access.scopes)(next);
}

/** The route handlers of one of the MCP's addresses. */
export function assistantRoute(path: McpPath) {
  const handler = async (req: Request) => withCors(await serve(req, path));
  return { GET: handler, POST: handler, DELETE: handler, OPTIONS: preflight };
}
