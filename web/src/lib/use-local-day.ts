"use client";

import { useEffect, useState } from "react";
import { localDay } from "@/engine/util";

/** How long to wait before looking at the date again: until just after local midnight, at most a minute. */
export function untilNextCheck(t: Date): number {
  const midnight = new Date(t);
  midnight.setHours(24, 0, 1, 0);
  return Math.min(60_000, Math.max(1000, midnight.getTime() - t.getTime()));
}

/**
 * Now, refreshed when the local date changes (spec 27): at midnight while the page is open, within a
 * minute after the time zone changes, and when the page is shown or focused again after a sleep, so a
 * streak or a plan never shows yesterday's day.
 */
export function useLocalDay(): Date {
  const [now, setNow] = useState(() => new Date());
  useEffect(() => {
    const day = localDay(now);
    let timer: ReturnType<typeof setTimeout> | undefined;
    const schedule = () => {
      clearTimeout(timer);
      timer = setTimeout(check, untilNextCheck(new Date()));
    };
    function check() {
      const t = new Date();
      if (localDay(t) !== day) setNow(t);
      else schedule();
    }
    schedule();
    document.addEventListener("visibilitychange", check);
    window.addEventListener("focus", check);
    return () => {
      clearTimeout(timer);
      document.removeEventListener("visibilitychange", check);
      window.removeEventListener("focus", check);
    };
  }, [now]);
  return now;
}
