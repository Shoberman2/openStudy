import type { Metadata } from "next";
import { LibraryProvider } from "@/lib/store";
import { ImportQueueProvider } from "@/lib/import-queue";
import { AppTheme } from "@/components/app/AppTheme";
import { ImportStatusLine } from "@/components/app/ImportStatusLine";
import { AccountBackup } from "@/lib/cloud-backup";
import { RememberInbox } from "@/lib/remember-inbox";
import { StudyInbox } from "@/lib/study-inbox";
import { QuestionWriter } from "@/lib/question-writer";

export const metadata: Metadata = { title: "OpenStudy" };

export default function AppLayout({ children }: { children: React.ReactNode }) {
  return (
    <LibraryProvider>
      <ImportQueueProvider>
        <AppTheme />
        <AccountBackup />
        <RememberInbox />
        <StudyInbox />
        <QuestionWriter />
        {children}
        <ImportStatusLine />
      </ImportQueueProvider>
    </LibraryProvider>
  );
}
