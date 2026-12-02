import type { Metadata } from "next";
import { LibraryProvider } from "@/lib/store";
import { ImportQueueProvider } from "@/lib/import-queue";
import { AppTheme } from "@/components/app/AppTheme";
import { ImportStatusLine } from "@/components/app/ImportStatusLine";

export const metadata: Metadata = { title: "OpenStudy" };

export default function AppLayout({ children }: { children: React.ReactNode }) {
  return (
    <LibraryProvider>
      <ImportQueueProvider>
        <AppTheme />
        {children}
        <ImportStatusLine />
      </ImportQueueProvider>
    </LibraryProvider>
  );
}
