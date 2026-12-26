import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import type { AccountState } from "@/lib/account";

let account: Pick<AccountState, "billing" | "signedIn"> | null = null;
vi.mock("@/lib/account", () => ({ useAccount: () => ({ account }) }));

const { NothingDue } = await import("./NothingDue");

const page = (who: typeof account) => {
  account = who;
  return renderToStaticMarkup(createElement(NothingDue, { next: null }));
};
const SIGN_IN = 'href="/app/signin?next=%2Fapp%2Fpractice&amp;mode=signin"';

describe("Practice with nothing due (spec 54)", () => {
  it("signed out, offers to sign in and come back to Practice", () => {
    const html = page({ billing: "on", signedIn: false });
    expect(html).toContain("Nothing due.");
    expect(html).toContain(SIGN_IN);
    expect(html).toContain("Back home");
  });

  it("with accounts off, says nothing is due and offers no sign-in", () => {
    const html = page({ billing: "off", signedIn: false });
    expect(html).toContain("Nothing due.");
    expect(html).toContain("Back home");
    expect(html).not.toContain("/app/signin");
  });

  it("does not say nothing is due at once when signed in, or before that is known: answers can be on their way", () => {
    for (const who of [{ billing: "on", signedIn: true }, null] as const) expect(page(who)).not.toContain("Nothing due.");
  });
});
