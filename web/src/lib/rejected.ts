// Supabase Auth's codes for a learner's token or session it turned down.
const REJECTED = new Set([
  "bad_jwt",
  "no_authorization",
  "refresh_token_already_used",
  "refresh_token_not_found",
  "session_expired",
  "session_not_found",
  "user_banned",
  "user_not_found",
  "validation_failed",
]);

/**
 * Whether Supabase Auth turned the learner's token or session down. Anything else (the server's own key
 * failing, throttling, no answer) means that it cannot say.
 */
export function isRejected(error: { name?: string; code?: string }): boolean {
  // A session that is gone comes back as "session missing", without its code.
  return error.name === "AuthSessionMissingError" || REJECTED.has(error.code ?? "");
}
