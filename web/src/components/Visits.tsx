"use client";

import { useEffect } from "react";
import { usePathname } from "next/navigation";
import { countPage, countRealVisit } from "@/lib/visits";

/** Counts visits to the website: every page, and once per visit whether a person is there (spec 53). Draws nothing. */
export function Visits() {
  const path = usePathname();
  useEffect(() => countPage(path), [path]);
  useEffect(countRealVisit, []);
  return null;
}
