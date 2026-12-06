import { describe, expect, it } from "vitest";
import { droppedEntries, readDropped } from "./folder-files";

// Minimal stand-ins for the browser's FileSystemEntry objects of a drop.
const file = (name: string) => ({ isFile: true, isDirectory: false, name, file: (ok: (f: File) => void) => ok(new File(["x"], name)) });
const dir = (name: string, children: unknown[]) => ({
  isFile: false,
  isDirectory: true,
  name,
  // Entries come a batch at a time, then an empty batch, as browsers do for big folders.
  createReader: () => {
    let at = 0;
    return {
      readEntries: (ok: (b: unknown[]) => void) => {
        ok(children.slice(at, at + 2));
        at += 2;
      },
    };
  },
});

describe("dropped folders (spec 47)", () => {
  it("reads every file, folders walked to the bottom in batches, hidden ones left out", async () => {
    const dropped = [
      dir("Books", [dir("Atomic Habits", [file("p1.png"), file("p2.png"), dir("Part 2", [file("p3.png")])]), file(".DS_Store"), dir(".git", [file("HEAD")]), dir("Deep Work", [file("notes.md")])]),
      file("loose.pdf"),
    ] as unknown as FileSystemEntry[];
    const { files: got, failed } = await readDropped(dropped);
    expect(failed).toBe(0);
    expect(got.map((g) => g.path)).toEqual(["Books/Atomic Habits/p1.png", "Books/Atomic Habits/p2.png", "Books/Atomic Habits/Part 2/p3.png", "Books/Deep Work/notes.md", "loose.pdf"]);
    expect(got[0].file.name).toBe("p1.png");
  });

  it("counts files and folders that could not be opened, and keeps what it could read", async () => {
    const broken = { isFile: true, isDirectory: false, name: "locked.pdf", file: (_ok: unknown, fail: () => void) => fail() };
    const unlisted = { isFile: false, isDirectory: true, name: "Private", createReader: () => ({ readEntries: (_ok: unknown, fail: () => void) => fail() }) };
    const dropped = [dir("Books", [file("p1.png"), broken, unlisted])] as unknown as FileSystemEntry[];
    const { files, failed } = await readDropped(dropped);
    expect(files.map((f) => f.path)).toEqual(["Books/p1.png"]);
    expect(failed).toBe(2);
  });

  it("keeps files dropped beside a folder for the usual import, an Apple Notes export included", () => {
    const notes = new File(["{}"], "apple-notes.json", { type: "application/json" });
    const books = dir("Books", []);
    const item = (entry: unknown, f: File | null) => ({ kind: "file", webkitGetAsEntry: () => entry, getAsFile: () => f });
    const dt = { items: [item(books, null), item(file("apple-notes.json"), notes), item(null, new File(["x"], "loose.pdf"))] } as unknown as DataTransfer;
    const got = droppedEntries(dt)!;
    expect(got.folders).toEqual([books]);
    expect(got.loose.map((f) => f.name)).toEqual(["apple-notes.json", "loose.pdf"]);
    expect(droppedEntries({ items: [item(file("a.pdf"), notes)] } as unknown as DataTransfer)).toBeNull();
  });
});
