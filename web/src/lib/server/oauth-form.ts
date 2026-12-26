import "server-only";
import { NO_STORE, readText } from "./http";
import type { TokenAnswer } from "./oauth";

/** Reads the form an assistant posts and sends the answer, which nothing may keep: it can hold tokens. */
export async function oauthForm(req: Request, answer: (form: URLSearchParams) => Promise<TokenAnswer>): Promise<Response> {
  const isForm = (req.headers.get("content-type") ?? "").toLowerCase().startsWith("application/x-www-form-urlencoded");
  const text = isForm ? await readText(req, 16 * 1024) : null;
  if (text === null) return Response.json({ error: "invalid_request", error_description: "Send a form (application/x-www-form-urlencoded) of at most 16 KB" }, { status: 400, headers: NO_STORE });
  try {
    const { status, body } = await answer(new URLSearchParams(text));
    const headers: Record<string, string> = { ...NO_STORE, pragma: "no-cache" };
    // RFC 6749 5.2: who tried a password is told which kind was refused.
    if (status === 401 && req.headers.has("authorization")) headers["www-authenticate"] = 'Basic realm="OpenStudy"';
    return Response.json(body, { status, headers });
  } catch {
    // The account server did not answer. Said as such, so the assistant tries again and keeps its connection.
    return Response.json({ error: "temporarily_unavailable" }, { status: 503, headers: NO_STORE });
  }
}
