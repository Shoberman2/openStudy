"use client";

// Practice with nothing to review now. The quiz link in a chat (spec 54) can open it signed out, while
// the answers an assistant saved are in the account: then signing in is the way on.
import { RefreshCw } from "lucide-react";
import Link from "next/link";
import { useEffect, useState } from "react";
import { relativeTime } from "@/engine/util";
import { useAccount } from "@/lib/account";
import { BackHeader, Loading, Page } from "./AppChrome";

/** How long it waits before it says nothing is due: answers can still be on their way from the account. */
const WAIT_MS = 1500;

export function NothingDue({ next }: { next: Date | null }) {
  const { account } = useAccount();
  const [waited, setWaited] = useState(false);
  useEffect(() => {
    const t = setTimeout(() => setWaited(true), WAIT_MS);
    return () => clearTimeout(t);
  }, []);
  // Signed out, or with accounts off, nothing is on its way.
  if (!waited && (!account || account.signedIn)) return <Loading />;
  const signedOut = account?.billing === "on" && !account.signedIn;
  return (
    <>
      <BackHeader href="/app" title="Practice" />
      <Page>
        <div className="py-14 text-center">
          <span className="mx-auto flex h-16 w-16 items-center justify-center rounded-full bg-blue-soft text-blue">
            <RefreshCw size={30} strokeWidth={2.75} />
          </span>
          <h1 className="mt-5 text-[26px] font-black">Nothing due.</h1>
          <p className="mt-1 text-muted">{next ? `Your next review is ${relativeTime(next)}.` : "Finish a lesson and its cards come back here for review."}</p>
          {signedOut ? (
            <>
              <p className="mt-1 text-muted">Answers your AI saves are kept in your account.</p>
              <div className="mt-7 flex flex-col items-center gap-2">
                <Link href="/app/signin?next=%2Fapp%2Fpractice&mode=signin" className="btn">
                  Sign in
                </Link>
                <Link href="/app" className="btn btn-ghost">
                  Back home
                </Link>
              </div>
            </>
          ) : (
            <Link href="/app" className="btn mt-7">
              Back home
            </Link>
          )}
        </div>
      </Page>
    </>
  );
}
