import "server-only";
import { isAuthSessionMissingError } from "@supabase/supabase-js";
// AI limits (spec 30): AI needs a signed-in account, each account has a number of AI actions a day, and
// the site starts no action whose most possible cost would take its spending for the day (UTC) past the
// daily stop. Every model call's cost is recorded from its token counts.
import { ACCOUNT_CENTS_PER_DAY, AI_ACTIONS_PER_DAY, centsUp, dailyCapCents, meter, type Meter } from "./ai-cost";
import { adminClient, billingEnabled } from "./billing";
import { aiEnabled, noAi } from "./claude";

export type AiAction = { meter: Meter; end: () => Promise<void> };

const refuse = (error: string, status: number) => Response.json({ error }, { status });

// Supabase Auth's codes for a learner token or session it rejected. Anything else (the server's own
// key failing, throttling, no answer) means the account server cannot say.
const TOKEN_REJECTED = new Set(["bad_jwt", "no_authorization", "session_expired", "session_not_found", "user_banned", "user_not_found"]);

/** The signed-in user, null without a valid token, or "down" when the account server cannot say. */
async function signedIn(req: Request): Promise<{ id: string } | null | "down"> {
  const m = /^Bearer\s+(.+)$/i.exec(req.headers.get("authorization") ?? "");
  if (!m) return null;
  try {
    const { data, error } = await adminClient().auth.getUser(m[1]);
    if (!error) return data.user;
    // A revoked session comes back as "session missing", without its code.
    if (isAuthSessionMissingError(error)) return null;
    return error.code && TOKEN_REJECTED.has(error.code) ? null : "down";
  } catch {
    return "down";
  }
}

/**
 * Starts one AI action, or the response that refuses it: `no_ai` (503) when this server has no model,
 * `sign_in` (401) without a signed-in account, `ai_limit` (429) when the account used its actions or
 * its spending today, `ai_paused` (503) when the action's most possible cost (`worst`, in cents) does not
 * fit in what the site has left today or the limits cannot be checked.
 * While the action runs, `worst` counts as spent, so actions at the same time cannot pass the daily stops.
 * Call `end()` once the model calls are done (also after a failure) to record what they really cost.
 */
export async function beginAi(req: Request, worst: number): Promise<AiAction | Response> {
  if (!aiEnabled()) return noAi();
  const m = meter();
  if (!billingEnabled()) {
    // No account server: limits cannot be kept, so only a local run uses AI (a developer's own key).
    if (process.env.VERCEL_ENV) return refuse("ai_paused", 503);
    return { meter: m, end: async () => {} };
  }
  const user = await signedIn(req);
  if (user === "down") return refuse("ai_paused", 503);
  if (!user) return refuse("sign_in", 401);
  const day = new Date().toISOString().slice(0, 10);
  // Rounded up to the database's 4 decimal places, so the same amount is released at the end.
  const reserve = centsUp(Math.max(0, worst));
  const { data, error } = await adminClient().rpc("ai_begin", {
    p_user: user.id,
    p_day: day,
    p_actions: AI_ACTIONS_PER_DAY,
    p_account_cents: ACCOUNT_CENTS_PER_DAY,
    p_cap_cents: dailyCapCents(process.env.OPENSTUDY_AI_DAILY_CENTS),
    p_reserve: reserve,
  });
  if (error) return refuse("ai_paused", 503);
  if (data === "account") {
    // The account's limits reset at the end of the UTC day this action was counted on; `retryIn`
    // (seconds) lets a device whose clock is off wait the right time.
    const reset = Date.parse(`${day}T00:00:00Z`) + 86_400_000;
    return Response.json({ error: "ai_limit", resetAt: new Date(reset).toISOString(), retryIn: Math.max(0, Math.ceil((reset - Date.now()) / 1000)) }, { status: 429 });
  }
  if (data !== "ok") return refuse("ai_paused", 503);
  return {
    meter: m,
    end: async () => {
      // A call that failed without its token counts keeps the whole hold: its cost is unknown.
      const cents = m.complete() ? m.cents() : Math.max(m.cents(), reserve);
      // A failed record keeps the hold as spent, which only stops AI sooner; the action already happened.
      await adminClient()
        .rpc("ai_end", { p_user: user.id, p_day: day, p_reserved: reserve, p_cents: cents })
        .then(
          () => undefined,
          () => undefined,
        );
    },
  };
}
