import { describe, expect, it } from "vitest";
import { readDropped } from "./folder-files";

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
    const got = await readDropped(dropped);
    expect(got.map((g) => g.path)).toEqual(["Books/Atomic Habits/p1.png", "Books/Atomic Habits/p2.png", "Books/Atomic Habits/Part 2/p3.png", "Books/Deep Work/notes.md", "loose.pdf"]);
    expect(got[0].file.name).toBe("p1.png");
  });
});
