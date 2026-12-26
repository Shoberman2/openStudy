"use client";

import Link from "next/link";
import { useAccount } from "@/lib/account";
import { useUserId } from "@/lib/cloud-backup";

/**
 * Practice with nothing due, signed out (spec 55): what an assistant saved is in the account, so the quiz
 * link in a chat needs a way there. It leads Home, where the account's library comes in and the quiz starts.
 * Nothing shows until it is known that nobody is signed in.
 */
export function SignInForSaved() {
  const { account } = useAccount();
  // The account is read once, when the page opens; this one follows a sign-in since, in any tab.
  const userId = useUserId();
  if (account?.billing !== "on" || account.signedIn || userId) return null;
  return (
    <p className="mt-8 text-[16px] text-muted">
      Answers your AI saves are kept in your account.{" "}
      <Link href="/app/signin?next=/app&mode=signin" className="-my-3 inline-block py-3 font-extrabold text-blue hover:underline">
        Sign in
      </Link>
    </p>
  );
}
