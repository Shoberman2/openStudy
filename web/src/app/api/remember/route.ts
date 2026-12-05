// Remember from your assistant (spec 43): an MCP with one tool, `remember`, that saves a fact to the
// Looked Up of the account whose assistant key signs the request, through the account's inbox.
// Write-only: it reads nothing back. Auth: Authorization: Bearer <assistant key from Profile>.
import { createMcpHandler, withMcpAuth } from "mcp-handler";
import { z } from "zod";
import { ASSISTANT_INSTRUCTIONS, cleanFact, DAILY_MAX, LIMITS } from "@/engine/remember";
import { billingEnabled } from "@/lib/server/billing";
import { saveFact, userForKey } from "@/lib/server/remember";

export const dynamic = "force-dynamic";

const text = (t: string, isError = false) => ({ content: [{ type: "text" as const, text: t }], ...(isError ? { isError: true } : {}) });

const mcp = createMcpHandler(
  (server) => {
    server.registerTool(
      "remember",
      {
        title: "Remember a fact",
        description:
          "Save a fact the user asked about to OpenStudy, where it is quizzed with spaced repetition until they remember it. " +
          "Save answers to eligible questions a person asked you directly in this chat and your reply answered: up to three facts per reply, one for each such question in the order asked, then any remaining for the main points of an answered comparison. " +
          "Not for a work request or task status (see the server instructions). " +
          "Keep private details out of the question, answer and source; save a general version if it still answers the question. " +
          "Write a short question that makes sense on its own, months later, without this conversation, and the shortest complete answer " +
          "(a few words, a name, or a number with its unit, when that answers it; an answer of four words or fewer is typed from memory, a longer one is a flashcard). " +
          "Saving the same question again does nothing.",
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
        return text("Saved to OpenStudy's Looked Up.");
      },
    );
  },
  { serverInfo: { name: "openstudy-remember", version: "1.0.0" }, instructions: ASSISTANT_INSTRUCTIONS },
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
