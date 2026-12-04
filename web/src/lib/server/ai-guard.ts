import "server-only";
// AI limits (spec 30): AI needs a signed-in account, each account has a number of AI actions a day, and
// the site stops AI for the rest of the day (UTC) once its spending reaches the daily stop. Every model
// call's cost is recorded from its token counts.
import { ACCOUNT_CENTS_PER_DAY, AI_ACTIONS_PER_DAY, dailyCapCents, meter, type Meter } from "./ai-cost";
import { adminClient, billingEnabled, userFromRequest } from "./billing";
import { aiEnabled, noAi } from "./claude";

export type AiAction = { meter: Meter; end: () => Promise<void> };

const refuse = (error: string, status: number) => Response.json({ error }, { status });

/**
 * Starts one AI action, or the response that refuses it: `no_ai` (503) when this server has no model,
 * `sign_in` (401) without a signed-in account, `ai_limit` (429) when the account used its actions or
 * its spending today, `ai_paused` (503) when the site reached its daily stop or the limits cannot be checked.
 * Call `end()` once the model calls are done (also after a failure) to record what they cost.
 */
export async function beginAi(req: Request): Promise<AiAction | Response> {
  if (!aiEnabled()) return noAi();
  const m = meter();
  if (!billingEnabled()) {
    // No account server: limits cannot be kept, so only a local run uses AI (a developer's own key).
    if (process.env.VERCEL_ENV) return refuse("ai_paused", 503);
    return { meter: m, end: async () => {} };
  }
  const user = await userFromRequest(req).catch(() => null);
  if (!user) return refuse("sign_in", 401);
  const day = new Date().toISOString().slice(0, 10);
  const { data, error } = await adminClient().rpc("ai_begin", {
    p_user: user.id,
    p_day: day,
    p_actions: AI_ACTIONS_PER_DAY,
    p_account_cents: ACCOUNT_CENTS_PER_DAY,
    p_cap_cents: dailyCapCents(process.env.OPENSTUDY_AI_DAILY_CENTS),
  });
  if (error) return refuse("ai_paused", 503);
  if (data === "account") return refuse("ai_limit", 429);
  if (data !== "ok") return refuse("ai_paused", 503);
  return {
    meter: m,
    end: async () => {
      const cents = m.cents();
      if (cents <= 0) return;
      // A failed record is not the learner's problem; the action already happened.
      await adminClient()
        .rpc("ai_spent", { p_user: user.id, p_day: day, p_cents: cents })
        .then(
          () => undefined,
          () => undefined,
        );
    },
  };
}
