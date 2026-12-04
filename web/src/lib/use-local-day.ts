"use client";

import { useEffect, useState } from "react";
import { localDay } from "@/engine/util";

/**
 * Now, refreshed when the local date changes (spec 27): at midnight while the page is open, and when the
 * page is shown or focused again after a sleep, so a streak or a plan never shows yesterday's day.
 */
export function useLocalDay(): Date {
  const [now, setNow] = useState(() => new Date());
  useEffect(() => {
    const day = localDay(now);
    const check = () => {
      const t = new Date();
      if (localDay(t) !== day) setNow(t);
    };
    const midnight = new Date(now);
    midnight.setHours(24, 0, 1, 0);
    const timer = setTimeout(check, Math.max(1000, midnight.getTime() - Date.now()));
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
