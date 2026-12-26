"use client";

// "Share usage data" in Settings (spec 12.3), for the library's events and the visits to the website.
const KEY = "openstudy.shareUsage";

/** The last choice this page made or read. A browser can refuse to save it, forget it or stop giving it back. */
let last = "on";
/** Whether what the browser holds can be older than that. */
let outdated = false;
/** From when to when sharing was off, as far as this page knows. "" is before the page opened, and not over yet. */
const pauses: { from: string; to: string }[] = [];

function take(choice: string, now = new Date().toISOString()) {
  if (choice === "off" && last !== "off") pauses.push({ from: now, to: "" });
  if (choice !== "off" && last === "off") pauses[pauses.length - 1].to = now;
  last = choice;
}

function look(now?: string) {
  try {
    if (!outdated) take(localStorage.getItem(KEY) ?? last, now);
  } catch {
    /* storage blocked */
  }
}

export function sharingUsage(): boolean {
  look();
  return last !== "off";
}

export function chooseSharing(on: boolean) {
  take(on ? "on" : "off");
  outdated = true;
  try {
    // The choice before goes first. That works in a full storage too, and what is there later is a later choice.
    localStorage.removeItem(KEY);
    outdated = false;
    localStorage.setItem(KEY, last);
  } catch {
    /* this page remembers it */
  }
}

/** Whether sharing was off at this moment. */
export const loggedWhileOff = (t: string) => pauses.some(({ from, to }) => from <= t && (!to || t <= to));

if (typeof window !== "undefined") {
  look("");
  // A choice in another tab counts here too, also when the browser cannot give it back later.
  window.addEventListener("storage", (e) => {
    if (e.key === KEY) outdated = false;
    look();
  });
}
