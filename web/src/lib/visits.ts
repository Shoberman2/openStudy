"use client";

// Anonymous counts of visits to the website (spec 53), in Vercel Web Analytics: which page, and
// whether a person was there. Never a set, a lesson, or anything typed or added.
import { track, type BeforeSendEvent } from "@vercel/analytics";
import { sharingUsage } from "./events";

// The labels a link uses to name its source. A label is a short plain word, so an email address or
// a sentence in its place is dropped.
const LABELS = ["ref", "utm_source", "utm_medium", "utm_campaign", "utm_term", "utm_content"];

/**
 * What leaves the browser with every count. Nothing when "Share usage data" is off. A set's or a
 * lesson's own id becomes [id], and what follows the question mark goes, except those labels.
 */
export function pageOnly(event: BeforeSendEvent): BeforeSendEvent | null {
  if (!sharingUsage()) return null;
  const url = new URL(event.url);
  const labels = new URLSearchParams();
  for (const name of LABELS) {
    const value = url.searchParams.get(name);
    if (value && /^[\w.~+ -]{1,60}$/.test(value)) labels.set(name, value);
  }
  url.pathname = url.pathname.replace(/^(\/app\/(?:p|learn|test))\/[^/]+/, "$1/[id]");
  url.search = labels.toString();
  url.hash = "";
  return { ...event, url: url.href };
}

/** Vercel's script also sends the page a visit came from. Keep the site, not the page or the search. */
export function siteOnly() {
  const link = document.referrer && new URL(document.referrer);
  const from = link && `${link.protocol}//${link.host}/`;
  Object.defineProperty(document, "referrer", { configurable: true, get: () => from });
}

const SIGNS_OF_A_PERSON = ["pointermove", "pointerdown", "wheel", "keydown"] as const;
const LISTEN = { capture: true, passive: true } as const;

/**
 * Most page views come from automated browsers, which open a page and leave. The first real
 * movement, tap, scroll or key press tells a person apart: one `real_visit` each time the site loads.
 */
export function countRealVisit(): () => void {
  const seen = (event: Event) => {
    if (!event.isTrusted) return; // made by a script
    stop();
    try {
      track("real_visit");
    } catch {
      /* counting never breaks a page */
    }
  };
  const stop = () => SIGNS_OF_A_PERSON.forEach((type) => window.removeEventListener(type, seen, LISTEN));
  SIGNS_OF_A_PERSON.forEach((type) => window.addEventListener(type, seen, LISTEN));
  return stop;
}
