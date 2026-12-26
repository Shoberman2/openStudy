"use client";

// "Share usage data" in Settings (spec 12.3), for the library's events and the visits to the website.
const KEY = "openstudy.shareUsage";

/**
 * Off on this page, which holds until it is switched on here or in another tab: a browser can refuse
 * to save it, forget it or stop giving it back.
 */
let off: "saved" | "unsaved" | null = null;

// The browser tells a page what its other tabs save.
if (typeof window !== "undefined") {
  window.addEventListener("storage", (e) => {
    if (e.key === KEY && e.newValue) off = e.newValue === "off" ? "saved" : null;
  });
}

function saved(): string | null {
  try {
    return localStorage.getItem(KEY);
  } catch {
    return null;
  }
}

export function sharingUsage(): boolean {
  // After an "off" that was saved, only another tab can have saved "on".
  return off ? off === "saved" && saved() === "on" : saved() !== "off";
}

export function chooseSharing(on: boolean) {
  off = on ? null : "unsaved";
  try {
    localStorage.setItem(KEY, on ? "on" : "off");
    if (!on) off = "saved";
  } catch {
    /* this page remembers an "off" */
  }
}
