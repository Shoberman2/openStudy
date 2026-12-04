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
 * Now, refreshed at least once a minute, just after local midnight, and when the page is shown or
 * focused again after a sleep (spec 27), so a streak, a plan or a due count never shows an old time or
 * yesterday's day, even after a time-zone change.
 */
export function useLocalDay(): Date {
  const [now, setNow] = useState(() => new Date());
  useEffect(() => {
    const timer = setTimeout(() => setNow(new Date()), untilNextCheck(new Date()));
    const check = () => {
      const t = new Date();
      if (localDay(t) !== localDay(now) || t.getTime() - now.getTime() >= 60_000) setNow(t);
    };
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
