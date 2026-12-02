// Library persistence (spec 21). Every change is put at once as its own small journal entry (a blind
// IndexedDB put, issued before the page can unload), then folded into the stored library in a
// read-modify-write that also deletes the entries it folded. Changes are record-level deltas, so a
// fold never overwrites another tab's pages with a stale copy, and a journal entry left by a page
// that closed before folding is folded in by the next tab to read. When one tab writes, the others
// re-read.
import { applyDelta, diffLibrary, type LibraryDelta } from "@/engine/delta";
import { commitPages, type CommitResult, type ImportSource } from "@/engine/imports";
import { emptyLibrary, normalizeLibrary, type RawLibrary } from "@/engine/library";
import type { Library, Page } from "@/engine/types";

export type JournalEntry = { key: string; deltas: LibraryDelta[] };

export type LibraryStorage = {
  read(): Promise<unknown>;
  /**
   * One transaction: `fn` gets the stored library and every journal entry (oldest first); what it
   * returns is written and those entries are deleted. Returning null writes nothing.
   */
  modify(fn: (raw: unknown, journal: JournalEntry[]) => Library | null): Promise<{ lib: Library; folded: string[] }>;
  /** A blind put of one change under its own key. */
  journal(key: string, deltas: LibraryDelta[]): Promise<void>;
  /** How many journal entries are waiting to be folded. */
  journalSize(): Promise<number>;
};

export type LibraryChannel = { post(): void; listen(cb: () => void): () => void };

const norm = (raw: unknown): Library => (raw ? normalizeLibrary(raw as RawLibrary) : emptyLibrary());
const fold = (raw: unknown, journal: JournalEntry[]): Library => journal.reduce((lib, e) => e.deltas.reduce(applyDelta, lib), norm(raw));

export class LibrarySync {
  latest: Library = emptyLibrary();
  readonly id = Math.random().toString(36).slice(2);
  /** Changed in memory, not yet put anywhere. */
  private pending: LibraryDelta[] = [];
  /** Put in the journal (or being put), not yet folded into the library. */
  private unfolded = new Map<string, LibraryDelta[]>();
  private chain: Promise<void> = Promise.resolve();
  private flushQueued = false;
  private seq = 0;
  private unlisten: (() => void) | null = null;
  private channel: LibraryChannel | null = null;

  constructor(
    private storage: LibraryStorage,
    private emit: (lib: Library) => void,
    private onError: (e: unknown) => void = () => undefined,
  ) {}

  async load(channel: LibraryChannel | null = null): Promise<Library> {
    this.close();
    this.channel = channel;
    this.unlisten = channel?.listen(() => void this.refresh()) ?? null;
    try {
      this.latest = await this.enqueue(() => this.readFolded());
    } catch {
      this.latest = emptyLibrary();
    }
    return this.latest;
  }

  close() {
    this.unlisten?.();
    this.unlisten = null;
    this.channel = null;
  }

  /** Change the library in memory now; the change is put on the next microtask. */
  update(fn: (lib: Library) => Library): void {
    const prev = this.latest;
    const next = fn(prev);
    if (next === prev) return;
    this.latest = next;
    this.emit(next);
    const d = diffLibrary(prev, next);
    if (!d) return;
    this.pending.push(d);
    this.scheduleFlush();
  }

  /** Explicit whole-library replace (Reset). Unwritten changes are dropped. */
  replace(lib: Library): Promise<void> {
    this.latest = lib;
    this.pending = [];
    this.unfolded.clear();
    this.emit(lib);
    return this.enqueue(async () => {
      await this.storage.modify(() => lib);
      this.channel?.post();
    });
  }

  /** Save imported pages (spec 21): duplicates are checked against what is stored at that moment. */
  commitImport(pages: Page[], src: ImportSource = {}): Promise<CommitResult> {
    return this.enqueue(async () => {
      await this.retryPending();
      let result: CommitResult | null = null;
      const { lib, folded } = await this.storage.modify((raw, journal) => {
        result = commitPages(fold(raw, journal), pages, src);
        return result.lib;
      });
      this.settled(folded);
      this.adopt(lib);
      if (result!.added.length) this.channel?.post();
      return { ...result!, lib: this.latest };
    });
  }

  /** Resolves once everything changed so far is folded into the stored library. */
  async settle(): Promise<void> {
    // Let a change made this tick reach its journal put first.
    await new Promise<void>((r) => queueMicrotask(r));
    return this.enqueue(async () => {
      await this.retryPending();
      await this.foldNow();
    });
  }

  private scheduleFlush() {
    if (this.flushQueued) return;
    this.flushQueued = true;
    queueMicrotask(() => {
      this.flushQueued = false;
      if (!this.pending.length) return;
      // The put goes out now, ahead of anything queued, so it survives the page closing.
      const deltas = this.pending.splice(0);
      const key = `${this.id}:${String(this.seq++).padStart(6, "0")}`;
      this.unfolded.set(key, deltas);
      const put = this.storage.journal(key, deltas).then(
        () => true,
        (e) => {
          // Not on disk: keep it as a pending change; it goes straight into the library next time.
          this.unfolded.delete(key);
          this.pending.unshift(...deltas);
          this.onError(e);
          return false;
        },
      );
      void this.enqueue(async () => {
        if (await put) await this.foldNow();
        else await this.retryPending();
      }).catch((e) => this.onError(e));
    });
  }

  /** Changes whose journal put failed go straight into the library. */
  private async retryPending() {
    if (!this.pending.length) return;
    const deltas = this.pending.splice(0);
    try {
      const { lib, folded } = await this.storage.modify((raw, journal) => deltas.reduce(applyDelta, fold(raw, journal)));
      this.settled(folded);
      this.afterFold(lib, folded);
    } catch (e) {
      this.pending.unshift(...deltas);
      throw e;
    }
  }

  private async foldNow() {
    let any = false;
    const { lib, folded } = await this.storage.modify((raw, journal) => {
      any = journal.length > 0;
      return any ? fold(raw, journal) : null;
    });
    if (!any) return;
    this.settled(folded);
    this.afterFold(lib, folded);
  }

  private settled(folded: string[]) {
    for (const k of folded) this.unfolded.delete(k);
  }

  /** Our own folds need no re-render; another tab's entries (or a closed page's) do. */
  private afterFold(lib: Library, folded: string[]) {
    if (folded.some((k) => !k.startsWith(`${this.id}:`))) this.adopt(lib);
    this.channel?.post();
  }

  /** The stored library with any journal entries folded in. */
  private async readFolded(): Promise<Library> {
    if ((await this.storage.journalSize().catch(() => 0)) > 0) {
      const { lib, folded } = await this.storage.modify(fold);
      this.settled(folded);
      return lib;
    }
    return norm(await this.storage.read());
  }

  /** Another tab wrote: re-read, then put our own unfolded changes back on top. */
  private refresh(): Promise<void> {
    return this.enqueue(async () => {
      try {
        this.adopt(await this.readFolded());
      } catch (e) {
        this.onError(e);
      }
    });
  }

  private adopt(stored: Library) {
    let lib = stored;
    for (const ds of this.unfolded.values()) lib = ds.reduce(applyDelta, lib);
    this.latest = this.pending.reduce(applyDelta, lib);
    this.emit(this.latest);
  }

  private enqueue<T>(task: () => Promise<T>): Promise<T> {
    const run = this.chain.then(task);
    this.chain = run.then(
      () => undefined,
      () => undefined,
    );
    return run;
  }
}
