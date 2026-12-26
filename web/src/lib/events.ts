"use client";

// Sends library events to the server (spec 12.3): categories and counts only, after a cursor,
// debounced, and never when the person turned "Share usage data" off.
import { pendingEvents } from "@/engine/events";
import type { LibEvent } from "@/engine/types";
import { chooseSharing, sharingUsage } from "./usage-choice";

export { sharingUsage };

const INSTALL_KEY = "openstudy.installId";
const CURSOR_KEY = "openstudy.eventsCursor";
const ANON_KEY = "openstudy.eventsAnonThrough";

function read(key: string): string | null {
  try {
    return localStorage.getItem(key);
  } catch {
    return null;
  }
}

function write(key: string, value: string) {
  try {
    localStorage.setItem(key, value);
  } catch {
    /* storage unavailable: events are sent again next time, the server keeps them anyway */
  }
}

export function installId(): string {
  let id = read(INSTALL_KEY);
  if (!id) {
    id = crypto.randomUUID();
    write(INSTALL_KEY, id);
  }
  return id;
}

/** While sharing was off on this page. The cursor passes over it too, but a browser can refuse to save that. */
const pauses: { from: string; to: string }[] = [];
let offSince = "";

/** Turning sharing back on starts from now, so events from while it was off stay on this device. */
export function setSharingUsage(on: boolean) {
  const now = new Date().toISOString();
  chooseSharing(on);
  if (!on) offSince ||= now;
  else {
    pauses.push({ from: offSince, to: now });
    offSince = "";
    write(CURSOR_KEY, now);
  }
}

/**
 * Signed out (spec 29): events logged until now, in any tab, that are not sent yet go without an
 * account from here on, so they never count for the next account signed in on this device.
 */
export function signedOutNow() {
  write(ANON_KEY, new Date().toISOString());
}

let inflight: Promise<void> | null = null;

/**
 * Sends the events after the cursor, batch after batch until none is left or one fails, one send at a
 * time. A call during a send waits for it, then sends what is still after the cursor, so it resolves
 * only once its events went (or could not): signing out waits for it.
 */
export function sendEvents(events: LibEvent[], keepalive = false): Promise<void> {
  if (inflight) return inflight.then(() => sendEvents(events, keepalive));
  const shared = events.filter((e) => !pauses.some(({ from, to }) => from <= e.t && e.t <= to));
  if (!sharingUsage() || !pendingEvents(shared, read(CURSOR_KEY)).length) return Promise.resolve();
  const run = send(shared, keepalive).finally(() => {
    inflight = null;
  });
  inflight = run;
  return run;
}

async function send(events: LibEvent[], keepalive: boolean): Promise<void> {
  try {
    const { accessToken, accountsUp } = await import("./auth");
    // Accounts off or down: nothing would store them; keep the cursor so they go once it is back.
    if (!(await accountsUp())) return;
    // The cursor only moves forward: turning sharing back on moves it to that moment.
    const later = (a: string | null, b: string | null) => (!a ? b : !b ? a : a > b ? a : b);
    let cursor = read(CURSOR_KEY);
    for (;;) {
      cursor = later(cursor, read(CURSOR_KEY));
      // Turning sharing off stops a send between batches.
      if (!sharingUsage()) return;
      const pending = pendingEvents(events, cursor);
      if (!pending.length) return;
      // Events from before a sign-out go on their own and without a token.
      const fromBefore = () => {
        const through = read(ANON_KEY);
        return through ? pending.filter((e) => e.t <= through) : [];
      };
      const token = fromBefore().length ? null : await accessToken().catch(() => null);
      // Checked again after waiting for the token: sharing, a sign-out and the cursor may have changed.
      if (!sharingUsage()) return;
      if (later(cursor, read(CURSOR_KEY)) !== cursor) continue;
      const before = fromBefore();
      const batch = before.length ? before : pending;
      const r = await fetch("/api/events", {
        method: "POST",
        keepalive,
        headers: { "Content-Type": "application/json", ...(token && !before.length ? { Authorization: `Bearer ${token}` } : {}) },
        body: JSON.stringify({ installId: installId(), platform: "web", appVersion: "web", events: batch }),
      });
      if (!r.ok) return;
      cursor = later(read(CURSOR_KEY), batch[batch.length - 1].t);
      write(CURSOR_KEY, cursor!);
    }
  } catch {
    /* offline: the cursor stays, so these go next time */
  }
}
