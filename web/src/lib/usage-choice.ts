"use client";

// "Share usage data" in Settings (spec 12.3), for the library's events and the visits to the website.
// The last choice counts, in whichever tab it was made. A browser can refuse to save it, or to give it
// back, so a page goes by its own choice until the saved one changes: then another tab chose later.
const KEY = "openstudy.shareUsage";

/** undefined when the browser does not let the page read. */
function saved(): string | null | undefined {
  try {
    return localStorage.getItem(KEY);
  } catch {
    return undefined;
  }
}

/** The choice made on this page, and what was saved after it. */
let here: { choice: string; saved: string | null | undefined } | null = null;

export function sharingUsage(): boolean {
  const now = saved();
  // The first one it can read again is from before.
  if (here && here.saved === undefined) here.saved = now;
  const last = here && (now === undefined || now === here.saved) ? here.choice : now;
  return last !== "off";
}

export function chooseSharing(on: boolean) {
  const choice = on ? "on" : "off";
  try {
    localStorage.setItem(KEY, choice);
  } catch {
    /* this page remembers it */
  }
  here = { choice, saved: saved() };
}
