import "server-only";
// Who an assistant's request is for and what it may do (spec 43, 54.4, 54.5): the one place that turns a
// key or a token into an account and permissions.
import { accessForToken, type Scope } from "./oauth";
import { accessForKey } from "./remember";

export type Access = {
  userId: string;
  scopes: Scope[];
  /** Connected with the account's assistant key, or by signing in. */
  via: "key" | "signIn";
};

/**
 * What a key or an access token allows, or null when it is not a live one. An access token counts only at
 * the address it was made for, which has to be one of `addresses`.
 */
export async function accessFor(token: string, addresses: string[]): Promise<Access | null> {
  const key = await accessForKey(token);
  if (key) return { userId: key.userId, scopes: key.canStudy ? ["facts", "study"] : ["facts"], via: "key" };
  const connection = await accessForToken(token, addresses);
  return connection && { ...connection, via: "signIn" };
}
