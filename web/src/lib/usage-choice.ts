"use client";

// "Share usage data" in Settings (spec 12.3), for the library's events and the visits to the website.
const KEY = "openstudy.shareUsage";
const inBrowser = typeof window !== "undefined";

/** The last choice this page knows of, when it was made, and whether the browser holds it. */
let last = { choice: "on", at: 0, saved: true };

// A browser can refuse to save a choice, forget it or stop giving it back. So the open tabs tell each other, too.
const tabs = inBrowser && typeof BroadcastChannel !== "undefined" ? new BroadcastChannel(KEY) : null;
if (tabs) {
  tabs.onmessage = ({ data }: MessageEvent<typeof last>) => {
    if (data.at > last.at) last = data;
  };
}

export function sharingUsage(): boolean {
  try {
    // A choice that was not saved is newer than what the browser holds.
    if (last.saved) last.choice = localStorage.getItem(KEY) ?? last.choice;
  } catch {
    /* storage blocked */
  }
  return last.choice !== "off";
}

export function chooseSharing(on: boolean) {
  last = { choice: on ? "on" : "off", at: Date.now(), saved: false };
  try {
    localStorage.setItem(KEY, last.choice);
    last.saved = true;
  } catch {
    /* the open tabs remember it */
  }
  tabs?.postMessage(last);
}

if (inBrowser) {
  sharingUsage();
  // Another tab saved a choice, maybe one opened before this version, which tells nobody: the browser holds the newest again.
  window.addEventListener("storage", ({ key, newValue }) => {
    if (key === KEY && newValue) last.saved = true;
  });
}
