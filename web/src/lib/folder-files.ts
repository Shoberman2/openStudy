"use client";

// Whole folders on the web (spec 47): a folder chosen with the folder picker or dropped on Import. Small
// on purpose: the import screen loads it at once, the reader (importer.ts) only when files are read.
import { isHiddenPath } from "@/engine/folders";

/** The study set each file from a folder belongs to: its pages take the name (read by importer.ts). */
export const fileFolders = new WeakMap<File, string>();

export type FolderFile = { file: File; path: string };

/** Picking a whole folder works in desktop browsers; iPhone and iPad Safari only pick files (the app picks folders). */
export function canPickFolders(): boolean {
  if (typeof document === "undefined") return false;
  const ios = /iPad|iPhone|iPod/.test(navigator.userAgent) || (/Macintosh/.test(navigator.userAgent) && navigator.maxTouchPoints > 1);
  return !ios && "webkitdirectory" in document.createElement("input");
}

/** Files from the folder picker, with the path below the chosen folder (its name first). */
export const pickedFolderFiles = (files: FileList | null): FolderFile[] => [...(files ?? [])].map((file) => ({ file, path: file.webkitRelativePath || file.name }));

/** A drop with a folder in it: the folders, read whole, and the files dropped beside them, read as usual. */
export type Dropped = { folders: FileSystemEntry[]; loose: File[] };

/**
 * What was dropped, taken while the drop event lasts: the folders and loose files when a folder is among
 * them, else null (plain files go the usual way).
 */
export function droppedEntries(dt: DataTransfer): Dropped | null {
  const items = [...dt.items].filter((i) => i.kind === "file");
  const entries = items.map((i) => i.webkitGetAsEntry?.() ?? null);
  if (!entries.some((e) => e?.isDirectory)) return null;
  const out: Dropped = { folders: [], loose: [] };
  items.forEach((item, i) => {
    const entry = entries[i];
    if (entry?.isDirectory) out.folders.push(entry);
    else {
      const file = item.getAsFile();
      if (file) out.loose.push(file);
    }
  });
  return out;
}

/** Files found in a folder, and how many files or sub-folders could not be opened. */
export type FolderRead = { files: FolderFile[]; failed: number };

/** Every file inside the dropped folders, walked to the bottom, hidden ones left out. */
export async function readDropped(entries: FileSystemEntry[]): Promise<FolderRead> {
  const out: FolderFile[] = [];
  let failed = 0;
  const walk = async (entry: FileSystemEntry, dir: string): Promise<void> => {
    const path = dir + entry.name;
    if (isHiddenPath(path)) return;
    if (entry.isFile) {
      const file = await new Promise<File | null>((res) => (entry as FileSystemFileEntry).file(res, () => res(null)));
      if (file) out.push({ file, path });
      else failed++;
      return;
    }
    if (!entry.isDirectory) return;
    const reader = (entry as FileSystemDirectoryEntry).createReader();
    // readEntries hands back a folder's entries a batch at a time, then an empty batch.
    for (;;) {
      const batch = await new Promise<FileSystemEntry[] | null>((res) => reader.readEntries(res, () => res(null)));
      if (!batch) {
        failed++;
        break;
      }
      if (!batch.length) break;
      for (const e of batch) await walk(e, path + "/");
    }
  };
  for (const e of entries) await walk(e, "");
  return { files: out, failed };
}
