// Whether the account has pages no assistant has read (spec 54.4): what a writer on the learner's own
// computer asks before it wakes a model. ?since= is the version it was given last: nothing changed, no list.
import { createHash } from "node:crypto";
import { getPublicOrigin } from "mcp-handler";
import { waitingPages } from "@/engine/study";
import { accessFor } from "@/lib/server/assistant-access";
import { billingEnabled } from "@/lib/server/billing";
import { NO_STORE } from "@/lib/server/http";
import { MCP_PATHS } from "@/lib/server/oauth";
import { accountLibrary, accountMark, markOf } from "@/lib/server/study";

export const dynamic = "force-dynamic";

/** Stands for these pages: other pages have another one, also when there are as many of them. */
const fingerprint = (pageIds: string[]) => createHash("sha256").update([...pageIds].sort().join("\n")).digest("hex").slice(0, 12);

export async function GET(req: Request): Promise<Response> {
  if (!billingEnabled()) return Response.json({ error: "study_off" }, { status: 503 });
  try {
    const token = /^Bearer +(\S+)$/i.exec(req.headers.get("authorization") ?? "")?.[1];
    const access = token ? await accessFor(token, MCP_PATHS.map((p) => `${getPublicOrigin(req)}${p}`)) : null;
    if (!access) return Response.json({ error: "unauthorized" }, { status: 401, headers: { "www-authenticate": "Bearer" } });
    if (!access.scopes.includes("study")) return Response.json({ error: "study_not_allowed" }, { status: 403 });
    // The version alone first: it is all most calls need.
    const now = await accountMark(access.userId);
    if (now === new URL(req.url).searchParams.get("since")) return Response.json({ version: now }, { headers: NO_STORE });
    const { lib, version, rows } = await accountLibrary(access.userId);
    const sets = lib.projects
      .map((p) => ({ p, unread: waitingPages(lib, p.id) }))
      .filter(({ unread }) => unread.length)
      .map(({ p, unread }) => ({ id: p.id, title: p.title, type: p.type ?? "book", unread: unread.length, fingerprint: fingerprint(unread) }));
    // Of what the list was made from, so nothing that arrived meanwhile is missed.
    return Response.json({ version: markOf(version, rows.at(-1)?.id), sets }, { headers: NO_STORE });
  } catch {
    return Response.json({ error: "server" }, { status: 503, headers: { "retry-after": "60" } });
  }
}
