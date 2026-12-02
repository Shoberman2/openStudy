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
};

export type LibraryChannel = { post(): void; listen(cb: () => void): () => void };

const norm = (raw: unknown): Library => (raw ? normalizeLibrary(raw as RawLibrary) : emptyLibrary());
const applyAll = (lib: Library, entries: JournalEntry[]) => entries.reduce((l, e) => e.deltas.reduce(applyDelta, l), lib);
const fold = (raw: unknown, journal: JournalEntry[]): Library => applyAll(norm(raw), journal);
const byKey = (a: JournalEntry, b: JournalEntry) => (a.key < b.key ? -1 : a.key > b.key ? 1 : 0);

export class LibrarySync {
  latest: Library = emptyLibrary();
  readonly id = Math.random().toString(36).slice(2);
  /** Changed in memory, not yet put anywhere. */
  private pending: LibraryDelta[] = [];
  /** Put in the journal (or being put), not yet folded into the library. */
  private unfolded = new Map<string, LibraryDelta[]>();
  /** Keys whose journal put has finished. */
  private landed = new Set<string>();
  /** Changes whose journal put failed; they go straight into the library, in their original order. */
  private failed: JournalEntry[] = [];
  /** Bumped by Reset: work queued before it must not show its result after it. */
  private generation = 0;
  private resetListeners = new Set<() => void>();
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

  /** Called synchronously when Reset replaces the library, before anything else can save. */
  onReset(cb: () => void): () => void {
    this.resetListeners.add(cb);
    return () => void this.resetListeners.delete(cb);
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

  /**
   * Explicit whole-library replace (Reset). Unwritten changes and every journal entry from before
   * it are dropped; changes made after it are kept.
   */
  replace(lib: Library): Promise<void> {
    this.generation++;
    const from = this.key(this.seq);
    this.latest = lib;
    this.pending = [];
    this.failed = [];
    this.unfolded.clear();
    this.landed.clear();
    for (const cb of this.resetListeners) cb();
    this.emit(lib);
    return this.enqueue(async () => {
      await this.transact((_raw, journal) => applyAll(lib, journal.filter((e) => this.mine(e.key) && e.key >= from)));
    });
  }

  /** Save imported pages (spec 21): duplicates are checked against what is stored at that moment. */
  commitImport(pages: Page[], src: ImportSource = {}): Promise<CommitResult> {
    const gen = this.generation;
    return this.enqueue(async () => {
      await this.retryFailed();
      let result: CommitResult | null = null;
      const { lib } = await this.transact((raw, journal) => {
        result = commitPages(fold(raw, journal), pages, src);
        return result.lib;
      });
      this.adopt(lib, gen);
      return { ...result!, lib: this.latest };
    });
  }

  /** Resolves once everything changed so far is folded into the stored library. */
  async settle(): Promise<void> {
    // Let a change made this tick reach its journal put first.
    await new Promise<void>((r) => queueMicrotask(r));
    return this.enqueue(async () => {
      await this.retryFailed();
      await this.foldNow();
    });
  }

  private key(seq: number) {
    // Fixed width, so keys sort in the order the changes were made.
    return `${this.id}:${String(seq).padStart(10, "0")}`;
  }

  private mine(key: string) {
    return key.startsWith(`${this.id}:`);
  }

  private scheduleFlush() {
    if (this.flushQueued) return;
    this.flushQueued = true;
    queueMicrotask(() => {
      this.flushQueued = false;
      if (!this.pending.length) return;
      // The put goes out now, ahead of anything queued, so it survives the page closing.
      const deltas = this.pending.splice(0);
      const key = this.key(this.seq++);
      const gen = this.generation;
      this.unfolded.set(key, deltas);
      const put = this.storage.journal(key, deltas).then(
        () => {
          if (gen === this.generation) this.landed.add(key);
          return true;
        },
        (e) => {
          // Not on disk: it goes straight into the library next, keeping its place in line.
          if (gen === this.generation) {
            this.unfolded.delete(key);
            this.failed.push({ key, deltas });
          }
          this.onError(e);
          return false;
        },
      );
      void this.enqueue(async () => {
        if (await put) await this.foldNow();
        else await this.retryFailed();
      }).catch((e) => this.onError(e));
    });
  }

  /**
   * Runs one storage transaction. Our own entries that had landed but are no longer in the journal
   * were folded by another tab: they stop being replayed over what we read. Any write tells the
   * other tabs to re-read.
   */
  private async transact(build: (raw: unknown, journal: JournalEntry[]) => Library | null) {
    let retire: string[] = [];
    let wrote = false;
    const out = await this.storage.modify((raw, journal) => {
      const present = new Set(journal.map((e) => e.key));
      retire = [...this.landed].filter((k) => !present.has(k));
      const next = build(raw, journal);
      wrote = next !== null;
      return next;
    });
    for (const k of [...retire, ...out.folded]) {
      this.unfolded.delete(k);
      this.landed.delete(k);
    }
    if (wrote) this.channel?.post();
    return out;
  }

  /** Changes whose journal put failed, folded in their original order among our other entries. */
  private async retryFailed() {
    if (!this.failed.length) return;
    const failed = this.failed.splice(0);
    const gen = this.generation;
    try {
      const { lib, folded } = await this.transact((raw, journal) => {
        // Our entries are numbered in the order they were made; another tab's keep their place.
        const out: JournalEntry[] = [];
        const queue = [...failed].sort(byKey);
        for (const e of journal) {
          if (this.mine(e.key)) while (queue.length && queue[0].key < e.key) out.push(queue.shift()!);
          out.push(e);
        }
        return fold(raw, [...out, ...queue]);
      });
      this.afterFold(lib, folded, gen);
    } catch (e) {
      if (gen === this.generation) this.failed.unshift(...failed);
      throw e;
    }
  }

  private async foldNow() {
    const gen = this.generation;
    const { lib, folded } = await this.transact((raw, journal) => (journal.length ? fold(raw, journal) : null));
    if (folded.length) this.afterFold(lib, folded, gen);
  }

  /** Our own folds need no re-render; another tab's entries (or a closed page's) do. */
  private afterFold(lib: Library, folded: string[], gen: number) {
    if (folded.some((k) => !this.mine(k))) this.adopt(lib, gen);
  }

  /** The stored library with any journal entries folded in. */
  private async readFolded(): Promise<Library> {
    try {
      return (await this.transact((raw, journal) => (journal.length ? fold(raw, journal) : null))).lib;
    } catch (e) {
      // The fold could not be written (storage full): show it anyway and keep the journal for later.
      this.onError(e);
      let view: Library | null = null;
      await this.transact((raw, journal) => {
        view = fold(raw, journal);
        return null;
      });
      return view!;
    }
  }

  /** Another tab wrote: re-read, then put our own unfolded changes back on top. */
  private refresh(): Promise<void> {
    const gen = this.generation;
    return this.enqueue(async () => {
      try {
        this.adopt(await this.readFolded(), gen);
      } catch (e) {
        this.onError(e);
      }
    });
  }

  private adopt(stored: Library, gen: number) {
    // Work queued before a Reset must not bring back what it cleared.
    if (gen !== this.generation) return;
    const own = [...[...this.unfolded].map(([key, deltas]) => ({ key, deltas })), ...this.failed].sort(byKey);
    this.latest = this.pending.reduce(applyDelta, applyAll(stored, own));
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
