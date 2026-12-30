import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import type { AccountState } from "@/lib/account";

let account: Pick<AccountState, "billing" | "signedIn"> | null = null;
let userId: string | null = null;
vi.mock("@/lib/account", () => ({ useAccount: () => ({ account }) }));
vi.mock("@/lib/cloud-backup", () => ({ useUserId: () => userId }));

const { SignInForSaved } = await import("./SignInForSaved");

/** `atOpen`: the account as it was read when the page opened. `now`: who is signed in since, in any tab. */
const shown = (atOpen: typeof account, now: string | null = null) => {
  account = atOpen;
  userId = now;
  return renderToStaticMarkup(createElement(SignInForSaved));
};

describe("the way to the saved answers, on Practice with nothing due (spec 55)", () => {
  it("offers to sign in, which leads Home, when signed out", () => {
    expect(shown({ billing: "on", signedIn: false })).toContain('href="/app/signin?next=/app&amp;mode=signin"');
  });

  it("offers nothing when signed in, with accounts off, or before that is known", () => {
    for (const who of [{ billing: "on", signedIn: true }, { billing: "off", signedIn: false }, null] as const) expect(shown(who)).toBe("");
  });

  it("stops offering once someone signed in, in another tab too", () => {
    expect(shown({ billing: "on", signedIn: false }, "user-1")).toBe("");
  });
});
