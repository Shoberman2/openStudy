"use client";

// "Share usage data" in Settings (spec 12.3), for the library's events and the visits to the website.
const KEY = "openstudy.shareUsage";

/** The last choice this page made or read. A browser can refuse to save it, forget it or stop giving it back. */
let last = "on";
/** Whether what the browser holds can be older than that. */
let outdated = false;

export function sharingUsage(): boolean {
  try {
    if (!outdated) last = localStorage.getItem(KEY) ?? last;
  } catch {
    /* storage blocked */
  }
  return last !== "off";
}

export function chooseSharing(on: boolean) {
  last = on ? "on" : "off";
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

if (typeof window !== "undefined") {
  sharingUsage();
  // A choice in another tab counts here too, also when the browser cannot give it back later.
  window.addEventListener("storage", (e) => {
    if (e.key === KEY) outdated = false;
    sharingUsage();
  });
}
