"use client";

import { useEffect } from "react";
import { Analytics } from "@vercel/analytics/next";
import { countRealVisit, pageOnly, siteOnly } from "@/lib/visits";

/** Counts visits to the website, once per page and once per person (spec 53). Draws nothing. */
export function Visits() {
  useEffect(() => {
    siteOnly();
    return countRealVisit();
  }, []);
  return <Analytics beforeSend={pageOnly} />;
}
