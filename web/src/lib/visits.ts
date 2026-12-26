"use client";

// Anonymous counts of visits to the website (spec 53), in Vercel Web Analytics: which page, and
// whether a person was there. Never a set, a lesson, or anything typed or added.
import { inject, pageview, track, type BeforeSendEvent } from "@vercel/analytics";
import { sharingUsage } from "./usage-choice";

/**
 * "Share usage data" is on, and this browser would remember it being switched off. Where nothing
 * can be stored the switch forgets, so nothing is counted there.
 */
function sharing(): boolean {
  try {
    localStorage.setItem("openstudy.canStore", "yes, it can");
    localStorage.removeItem("openstudy.canStore");
    return localStorage.getItem("openstudy.shareUsage") !== "off" && sharingUsage();
  } catch {
    return false;
  }
}

// Every page of the website, a set's or a lesson's own id as [id]. visits.test.ts compares this
// with src/app.
const PAGES = [
  "/",
  "/app",
  "/app/excerpt",
  "/app/import",
  "/app/learn/[id]",
  "/app/p/[id]",
  "/app/p/[id]/book",
  "/app/p/[id]/slides",
  "/app/plan",
  "/app/plus",
  "/app/practice",
  "/app/profile",
  "/app/remember",
  "/app/settings",
  "/app/signin",
  "/app/sort",
  "/app/test/[id]",
  "/app/welcome",
  "/auth/reset",
  "/privacy",
  "/terms",
];

/** The page an address shows. An address without a page is whatever somebody typed, so all of those are one. */
export function pageAt(path: string): string {
  const page = path.replace(/^(\/app\/(?:p|learn|test))\/[^/]+/, "$1/[id]");
  return PAGES.includes(page) ? page : "/[not-found]";
}

// The labels a link uses to name the site or campaign it stands in, such as "news" or
// "back-to-school-2026". Not utm_term and utm_content: those are the words somebody searched and
// the ad they saw. A sentence, an address, a phone number or an id is no label and is dropped.
const LABELS = ["ref", "utm_source", "utm_medium", "utm_campaign"];
const LABEL = /^(?=.{1,40}$)(?!(\D*\d){9})[a-z]+\d{0,4}([._-]([a-z]+\d{0,4}|\d{1,4}))*$/i;

function sourceLabels(address: string): string {
  const given = new URL(address).searchParams;
  const kept = new URLSearchParams();
  for (const name of LABELS) {
    const value = given.get(name);
    if (value && LABEL.test(value)) kept.set(name, value);
  }
  return kept.toString();
}

// Read when the site loads, before the app can send somebody on: the labels this visit arrived
// with, and the site it came from, which Vercel's script takes from document.referrer, without
// the page or the search on that site. Neither is kept while "Share usage data" is off.
let arrivedWith = "";
let cameFrom = "";
if (typeof window !== "undefined") {
  const shared = sharing();
  if (shared) arrivedWith = sourceLabels(window.location.href);
  try {
    const link = shared && document.referrer && new URL(document.referrer);
    if (link) cameFrom = `${link.protocol}//${link.host}/`;
    Object.defineProperty(document, "referrer", { configurable: true, get: () => cameFrom });
  } catch {
    // This browser does not let a page change it. trimmed() sees to the rest.
  }
}

/**
 * What leaves the browser with every count: the page and the labels, never the rest of the address.
 * The first page gets the labels the visit arrived with, also when the app sent the person on.
 */
export function trimmed(event: BeforeSendEvent): BeforeSendEvent | null {
  // Nothing at all while "Share usage data" is off, and nothing rather than another site's search.
  if (!sharing() || document.referrer !== cameFrom) return null;
  const url = new URL(event.url);
  url.pathname = pageAt(url.pathname);
  url.search = sourceLabels(event.url);
  url.hash = "";
  if (event.type === "pageview") {
    if (!url.search) url.search = arrivedWith;
    arrivedWith = "";
  }
  return { ...event, url: url.href };
}

/** Counts a page. Vercel's script loads with the first one, so never while "Share usage data" is off. */
export function countPage(path: string) {
  if (!sharing()) return;
  // Vercel gives every build its own addresses for the script and the counts.
  inject(
    { framework: "next", disableAutoTrack: true, beforeSend: trimmed, basePath: process.env.NEXT_PUBLIC_VERCEL_OBSERVABILITY_BASEPATH },
    process.env.NEXT_PUBLIC_VERCEL_OBSERVABILITY_CLIENT_CONFIG,
  );
  pageview({ route: pageAt(path), path });
}

const SIGNS_OF_A_PERSON = ["pointermove", "pointerdown", "wheel", "keydown"] as const;
const LISTEN = { capture: true, passive: true } as const;

/**
 * Most page views come from automated browsers, which open a page and leave. The first real
 * movement, tap, scroll or key press tells a person apart: one `real_visit` each time the site loads.
 */
export function countRealVisit(): () => void {
  const seen = (event: Event) => {
    // Made by a script, not to be counted, or before the first page was counted.
    if (!event.isTrusted || !sharing() || !window.va) return;
    stop();
    track("real_visit");
  };
  const stop = () => SIGNS_OF_A_PERSON.forEach((type) => window.removeEventListener(type, seen, LISTEN));
  SIGNS_OF_A_PERSON.forEach((type) => window.addEventListener(type, seen, LISTEN));
  return stop;
}
