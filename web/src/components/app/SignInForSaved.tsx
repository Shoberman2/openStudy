"use client";

import Link from "next/link";
import { useAccount } from "@/lib/account";

/**
 * Practice with nothing due, signed out (spec 55): what an assistant saved is in the account, so the quiz
 * link in a chat needs a way there. Nothing shows until it is known that nobody is signed in.
 */
export function SignInForSaved() {
  const { account } = useAccount();
  if (account?.billing !== "on" || account.signedIn) return null;
  return (
    <p className="mt-8 text-[16px] text-muted">
      Answers your AI saves are kept in your account.{" "}
      <Link href="/app/signin?next=/app/practice&mode=signin" className="font-extrabold text-blue hover:underline">
        Sign in
      </Link>
    </p>
  );
}
