import { isAuthSessionMissingError, type AuthError } from "@supabase/supabase-js";

// Supabase Auth's codes for a learner's token or session it rejected.
const REJECTED = new Set(["bad_jwt", "no_authorization", "session_expired", "session_not_found", "user_banned", "user_not_found"]);

/**
 * Whether Supabase Auth turned the learner's token or session down. Anything else (the server's own key
 * failing, throttling, no answer) means that it cannot say.
 */
export function isRejected(error: AuthError): boolean {
  // A revoked session comes back as "session missing", without its code.
  return isAuthSessionMissingError(error) || REJECTED.has(error.code ?? "");
}
