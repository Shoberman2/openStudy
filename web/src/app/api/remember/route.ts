// Remember from your assistant (spec 43): an MCP whose `remember` tool saves a fact to the Looked Up of
// the account whose assistant key signs the request, through the account's inbox, and whose `forget`
// tool removes one it saved (spec 51). Write-only: it reads nothing back, and both answer the same
// whether or not the question was saved. Auth: Authorization: Bearer <assistant key from Profile>.
import { createMcpHandler, withMcpAuth } from "mcp-handler";
import { z } from "zod";
import { ASSISTANT_INSTRUCTIONS, cleanFact, cleanQuestion, DAILY_MAX, FORGET_DESCRIPTION, FORGET_REPLY, LIMITS, TOOL_DESCRIPTION } from "@/engine/remember";
import { billingEnabled } from "@/lib/server/billing";
import { SITE } from "@/lib/server/mail";
import { forgetQuestion, saveFact, userForKey } from "@/lib/server/remember";

export const dynamic = "force-dynamic";

const text = (t: string, isError = false) => ({ content: [{ type: "text" as const, text: t }], ...(isError ? { isError: true } : {}) });

/** What remember answers when it saves, with where the quiz is (spec 54). No full stop: apps can take it for part of the link. */
const SAVED_REPLY = `Saved to OpenStudy's Looked Up. The user's quiz is at ${SITE}/app/practice`;

const mcp = createMcpHandler(
  (server) => {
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
      },
      async (input, ctx) => {
        const fact = cleanFact(input);
        if ("error" in fact) return text(fact.error === "empty" ? "Nothing saved: the question and the answer are both needed." : "Nothing saved: the question, answer or source is too long.", true);
        const userId = ctx.http?.authInfo?.extra?.userId;
        if (typeof userId !== "string") return text("Nothing saved: OpenStudy does not know which account to save to.", true);
        const r = await saveFact(userId, fact);
        // The same answer when the question was saved before: the key never tells what is saved.
        if (r === "daily_max") return text(`Nothing saved: ${DAILY_MAX} facts were saved in the last day, the most it takes.`, true);
        return text(SAVED_REPLY);
      },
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
      },
      async (input, ctx) => {
        const question = cleanQuestion(input.question);
        if (!question) return text("Nothing removed: the question is needed.", true);
        const userId = ctx.http?.authInfo?.extra?.userId;
        if (typeof userId !== "string") return text("Nothing removed: OpenStudy does not know which account to remove from.", true);
        await forgetQuestion(userId, question);
        return text(FORGET_REPLY);
      },
    );
  },
  {
    serverInfo: { name: "openstudy-remember", version: "1.0.0" },
    instructions: ASSISTANT_INSTRUCTIONS,
    // The tools never change while an assistant is connected. Offering to announce changes made each one
    // hold a stream open until the function timed out, 300 billed seconds at a time.
    capabilities: { tools: { listChanged: false } },
  },
);

// Every request needs a live assistant key; a missing or removed one gets a 401.
const authed = withMcpAuth(
  mcp,
  async (_req, token) => {
    const userId = token ? await userForKey(token) : null;
    return userId ? { token: token!, clientId: "openstudy-assistant-key", scopes: [], extra: { userId } } : undefined;
  },
  { required: true },
);

async function handler(req: Request): Promise<Response> {
  if (!billingEnabled()) return Response.json({ error: "remember_off" }, { status: 503 });
  return authed(req);
}

export { handler as GET, handler as POST, handler as DELETE };
