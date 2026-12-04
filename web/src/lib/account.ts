"use client";

// The signed-in account and its subscription (spec 11.3 to 11.5). Every screen reads account
// state through this file. Billing is off when this server has no accounts configured: then
// everyone is signed out and nothing is locked. Accounts can be on while Plus is not for sale
// (spec 24): then nothing is locked either.
import { useEffect, useState } from "react";
import type { Entitlement } from "@/engine/profile";
import { CONFIG_MAX_AGE, fetchMe, forSaleAnswer, serverConfig } from "./auth";

export type AccountState = {
  /** "off": no accounts or payments configured on this server. */
  billing: "on" | "off";
  /** OpenStudy Plus is for sale. False means everything is free, signed in or not. */
  plus: boolean;
  signedIn: boolean;
  userId?: string;
  email?: string;
  entitlement: Entitlement;
  /** The server could not be reached; the entitlement is the cached one (11.5 offline grace). */
  offline?: boolean;
};

export const BILLING_OFF: AccountState = { billing: "off", plus: false, signedIn: false, entitlement: { active: true, status: "none" } };

export async function loadAccount(): Promise<AccountState> {
  const r = await fetchMe();
  if (r.kind === "off") return BILLING_OFF;
  const { payments: plus } = await serverConfig();
  if (r.kind === "signed-out") return { billing: "on", plus, signedIn: false, entitlement: { active: false, status: "none" } };
  return { billing: "on", plus, signedIn: true, userId: r.me.userId, email: r.me.email, entitlement: r.me.entitlement, offline: r.offline };
}

/** Plus is needed for this action: Plus is for sale and the account has no active subscription. */
export function needsPlus(account: AccountState | null): boolean {
  return !!account && account.billing === "on" && account.plus && !account.entitlement.active;
}

/**
 * Whether Plus is for sale now (spec 24). Free is believed at once; for sale only from a fresh answer
 * that no newer one contradicts, so nothing locks and no offer shows on an old or failed answer.
 */
export async function plusForSaleNow(fresh = false): Promise<boolean> {
  // `fresh`: back online, a free answer cached from a failed request is not believed.
  if (fresh) return forSaleAnswer();
  const c = await serverConfig();
  if (!(c.accounts && c.payments)) return false;
  return forSaleAnswer();
}

/** Whether this account would need Plus if it were for sale: accounts are on and it has no active subscription. */
export const couldNeedPlus = (account: AccountState | null): boolean => !!account && account.billing === "on" && !account.entitlement.active;

/**
 * Plus is needed right now: the account has none and the server says, freshly, that it is for sale.
 * Never from the account's own flag, which is as old as the screen.
 */
export async function needsPlusNow(account: AccountState | null): Promise<boolean> {
  return couldNeedPlus(account) && (await plusForSaleNow());
}

const PLUS_RECHECK = "openstudy:plus-recheck";
/**
 * Every open Plus screen in this tab asks the server again now (spec 24). Given `false`, an answer the
 * server just gave (Plus is not for sale, or checkout was refused as off), they show it at once instead,
 * so a screen behind a paywall opens without waiting on another request.
 */
export function recheckPlus(answer?: false) {
  window.dispatchEvent(new CustomEvent(PLUS_RECHECK, { detail: answer }));
}

/**
 * Whether Plus is for sale, from the server config alone (null while it is asked); spec 24. Asked again
 * when the tab comes back into view or online, when a checkout is refused, and 5 minutes after each answer, so an open screen
 * follows the switch. A "for sale" answer lasts 5 minutes, even in a tab that slept or whose clock was
 * set back: then it is null (no offer, no lock) until answered again. Offline, nothing is for sale.
 */
export function usePlusForSale(): boolean | null {
  const [forSale, setForSale] = useState<boolean | null>(null);
  useEffect(() => {
    let alive = true;
    let asked = 0;
    let next: ReturnType<typeof setTimeout> | undefined;
    // The answer shown now, and when it came: a "for sale" older than 5 minutes is not shown. Its age
    // is read on both clocks: the wall clock runs on while the computer sleeps, the monotonic one
    // when the wall clock is set back.
    let shown: { f: boolean; at: number; mono: number } | null = null;
    const show = (f: boolean | null) => {
      shown = f === null ? null : { f, at: Date.now(), mono: performance.now() };
      setForSale(f);
    };
    const expired = (s: { at: number; mono: number }) => Date.now() - s.at >= CONFIG_MAX_AGE || performance.now() - s.mono >= CONFIG_MAX_AGE;
    const ask = (fresh = false) => {
      if (shown?.f && expired(shown)) show(null);
      const mine = ++asked;
      void plusForSaleNow(fresh).then((f) => {
        if (!alive || mine !== asked) return;
        show(f);
        clearTimeout(next);
        next = setTimeout(() => ask(), CONFIG_MAX_AGE);
      });
    };
    const onShow = () => {
      if (document.visibilityState === "visible") ask();
    };
    const onOffline = () => {
      asked++;
      show(false);
    };
    const onOnline = () => ask(true);
    const onRecheck = (e: Event) => {
      if ((e as CustomEvent).detail !== false) return ask(true);
      // Free is believed at once (spec 24): any answer still on its way is dropped.
      asked++;
      show(false);
      clearTimeout(next);
      next = setTimeout(() => ask(), CONFIG_MAX_AGE);
    };
    ask();
    document.addEventListener("visibilitychange", onShow);
    window.addEventListener("focus", onShow);
    window.addEventListener("online", onOnline);
    window.addEventListener(PLUS_RECHECK, onRecheck);
    window.addEventListener("offline", onOffline);
    return () => {
      alive = false;
      clearTimeout(next);
      document.removeEventListener("visibilitychange", onShow);
      window.removeEventListener("focus", onShow);
      window.removeEventListener("online", onOnline);
      window.removeEventListener(PLUS_RECHECK, onRecheck);
      window.removeEventListener("offline", onOffline);
    };
  }, []);
  return forSale;
}

export function useAccount(): { account: AccountState | null; reload: () => void } {
  const [account, setAccount] = useState<AccountState | null>(null);
  const [n, setN] = useState(0);
  useEffect(() => {
    let alive = true;
    void loadAccount().then((a) => alive && setAccount(a));
    return () => {
      alive = false;
    };
  }, [n]);
  return { account, reload: () => setN((x) => x + 1) };
}
