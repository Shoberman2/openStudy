"use client";

// While files are still being read, other app screens show one quiet line (spec 21). Players and
// onboarding have their own bottom bars, so it stays off those.
import Link from "next/link";
import { usePathname } from "next/navigation";
import { useImportQueue } from "@/lib/import-queue";

const HIDDEN = /^\/app\/(import|learn|test|practice|welcome)(\/|$)/;

export function ImportStatusLine() {
  const { reading, paused, counts } = useImportQueue();
  const path = usePathname() ?? "";
  if (!reading || HIDDEN.test(path)) return null;
  // A study book saved as a PDF (spec 45) prints without it.
  const book = /^\/app\/p\/[^/]+\/book\/?$/.test(path);
  return (
    <div className={`fixed inset-x-0 bottom-0 z-20 bg-shelf ${book ? "print:hidden" : ""}`} role="status" data-testid="import-status-line">
      <div className="mx-auto flex w-full max-w-[640px] items-center justify-between gap-3 px-4 py-1.5">
        <p className="text-[16px] font-bold">{paused ? `Import paused at ${counts.finished} of ${counts.total}` : `Reading ${counts.finished} of ${counts.total}`}</p>
        <Link href="/app/import" className="inline-flex min-h-11 items-center px-2 font-extrabold text-blue hover:underline">
          View
        </Link>
      </div>
    </div>
  );
}
