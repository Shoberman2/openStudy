import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import type { AccountState } from "@/lib/account";

let account: Pick<AccountState, "billing" | "signedIn"> | null = null;
vi.mock("@/lib/account", () => ({ useAccount: () => ({ account }) }));

const { SignInForSaved } = await import("./SignInForSaved");

const shown = (who: typeof account) => {
  account = who;
  return renderToStaticMarkup(createElement(SignInForSaved));
};

describe("the way to the saved answers, on Practice with nothing due (spec 55)", () => {
  it("offers to sign in and come back to Practice when signed out", () => {
    expect(shown({ billing: "on", signedIn: false })).toContain('href="/app/signin?next=/app/practice&amp;mode=signin"');
  });

  it("offers nothing when signed in, with accounts off, or before that is known", () => {
    for (const who of [{ billing: "on", signedIn: true }, { billing: "off", signedIn: false }, null] as const) expect(shown(who)).toBe("");
  });
});
