// Whole folders (spec 47): every file in a chosen or dropped folder is read, and each folder becomes its
// own study set, named after it. Paths are "/"-separated and start with the chosen folder's own name.

/**
 * The study set a file belongs to, from its path: the folder directly inside the chosen one (a folder
 * of book folders gives one set per book, chapters in deeper folders included), or the chosen folder
 * itself for its own files. A file chosen on its own (no folder) has none.
 */
export function folderSetName(path: string): string | undefined {
  const parts = path.split("/").filter(Boolean);
  const name = parts.length >= 3 ? parts[1] : parts.length === 2 ? parts[0] : undefined;
  const clean = name?.replace(/\s+/g, " ").trim();
  return clean || undefined;
}

/** Hidden files and folders (".DS_Store", ".git/...") are never read. */
export const isHiddenPath = (path: string) => path.split("/").some((part) => part.startsWith("."));

/** Files in the order a person sees them in a folder: "Page 2" before "Page 10". */
export function byPath<T>(items: T[], pathOf: (t: T) => string): T[] {
  return items
    .map((t, i) => ({ t, i, path: pathOf(t) }))
    .sort((a, b) => a.path.localeCompare(b.path, undefined, { numeric: true, sensitivity: "base" }) || a.i - b.i)
    .map((x) => x.t);
}

/**
 * A page's set once its folder is known. A Books excerpt or a Kindle highlight or note names its own book
 * (`verbatim`, `sourceBook`), so it keeps that title; every other page takes the folder's name, marked
 * `setFrom: "folder"` so Sort joins it only to a set of the exact same name.
 */
export function inFolder(page: { verbatim?: boolean; sourceBook?: string; suggestedTitle?: string }, folder: string | undefined): { suggestedTitle?: string; setFrom?: "folder" } {
  const own = (page.verbatim || page.sourceBook) && page.suggestedTitle?.trim();
  return !folder || own ? { suggestedTitle: page.suggestedTitle } : { suggestedTitle: folder, setFrom: "folder" };
}

/** A page's suggested title once its folder is known (see `inFolder`). */
export const titleInFolder = (page: { verbatim?: boolean; sourceBook?: string; suggestedTitle?: string }, folder: string | undefined) =>
  inFolder(page, folder).suggestedTitle;
