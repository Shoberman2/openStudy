"use client";

// Shows the paywall instead of a screen that needs OpenStudy Plus (spec 11.5: studying your own
// projects). Sample projects, Looked Up and a server without billing stay open. `free`: what to show
// instead of the paywall (Practice of the free sets only, spec 49).
import { useRouter } from "next/navigation";
import { useState, type ReactNode } from "react";
import { couldNeedPlus, useAccount, usePlusForSale } from "@/lib/account";
import { Loading, Page } from "./AppChrome";
import { Paywall } from "./Paywall";

export function PlusGate({ locked, from, children, free: freeFor }: { locked: boolean; from: string; children: ReactNode; free?: (forSale: boolean | null) => ReactNode }) {
  const { account } = useAccount();
  const forSale = usePlusForSale();
  const router = useRouter();
  // The last answer the server gave: a free version shown on "for sale" stays while it is asked again.
  const [last, setLast] = useState<boolean | null>(null);
  if (forSale !== null && forSale !== last) setLast(forSale);
  // The free version gets the gate's own answer, so the two never disagree.
  const free = freeFor?.(forSale);
  if (!locked) return <>{children}</>;
  // Free (spec 24): no need to wait for the account itself.
  if (forSale === false) return <>{children}</>;
  if (!account) return <Loading />;
  if (!couldNeedPlus(account)) return <>{children}</>;
  // Locked only on a current answer that Plus is for sale, never on the account's own flag. While it is
  // asked, a screen that was free stays open and one that was for sale waits.
  // The free version is safe on any answer, so it stays open while Plus is asked again (no lost place).
  if (forSale === null) return free && (account.plus || last === true) ? <>{free}</> : account.plus ? <Loading /> : <>{children}</>;
  if (free) return <>{free}</>;
  const here = typeof window === "undefined" ? "/app" : window.location.pathname + window.location.search;
  return (
    <Page>
      <Paywall from={from} returnTo={here} onClose={() => router.replace("/app")} />
    </Page>
  );
}
