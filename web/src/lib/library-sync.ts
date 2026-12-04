// Library persistence (spec 21). Every change is put at once as its own small journal entry (a blind
// IndexedDB put, issued before the page can unload), then folded into the stored library in a
// read-modify-write that also deletes the entries it folded. Changes are record-level deltas, so a
// fold never overwrites another tab's pages with a stale copy, and a journal entry left by a page
// that closed before folding is folded in by the next tab to read. When one tab writes, the others
// re-read. Reset stamps the library with a new reset id; entries and imports begun under an older
// one are dropped, in every tab.
import { applyDelta, diffLibrary, restrictDelta, touchedBy, type LibraryDelta } from "@/engine/delta";
import { commitPages, IMPORT_STOPPED, type CommitResult, type ImportSource } from "@/engine/imports";
import { emptyLibrary, normalizeLibrary, type RawLibrary } from "@/engine/library";
import type { Library, Page } from "@/engine/types";

/** `epoch` is the library's reset id when the change was made. */
export type JournalEntry = { key: string; deltas: LibraryDelta[]; epoch?: string };

/** Calls take effect in the order they are made (IndexedDB runs read-write transactions in order). */
export type LibraryStorage = {
  /**
   * One transaction: `fn` gets the stored library and every journal entry (oldest first); what it
   * returns is written and those entries are deleted. Returning null writes nothing.
   */
  modify(fn: (raw: unknown, journal: JournalEntry[]) => Library | null): Promise<{ lib: Library; folded: string[] }>;
  /** A blind put of one change under its own key. */
  journal(key: string, deltas: LibraryDelta[], epoch?: string): Promise<void>;
  /**
   * Reset: one transaction with no reads that puts `lib` and deletes every journal entry. Nothing in
   * it waits on the page, so it is stored even when the page closes right after.
   */
  reset(lib: Library): Promise<void>;
};

export type LibraryChannel = { post(): void; listen(cb: () => void): () => void };

const norm = (raw: unknown): Library => (raw ? normalizeLibrary(raw as RawLibrary) : emptyLibrary());
const epochOf = (lib: Library) => lib.webStudy?.resetId;
const applyAll = (lib: Library, entries: JournalEntry[]) => entries.reduce((l, e) => e.deltas.reduce(applyDelta, l), lib);
/** The stored library with the journal applied; entries from before its last Reset are skipped. */
const fold = (raw: unknown, journal: JournalEntry[]): Library => {
  const base = norm(raw);
  return applyAll(
    base,
    journal.filter((e) => e.epoch === epochOf(base)),
  );
};

/**
 * One of this tab's changes. `inflight`: being put. `landed`: in the journal. `failed`: the put
 * failed, so it is written straight into the library. `done`: in the stored library.
 */
type Own = JournalEntry & { state: "inflight" | "landed" | "failed" | "done"; put?: Promise<boolean> };

/** Thrown by `commitChange` when the library was Reset (here or in another tab) since the work began. */
export const CHANGE_STOPPED = "change_stopped";

export class LibrarySync {
  latest: Library = emptyLibrary();
  readonly id = Math.random().toString(36).slice(2);
  /** Changed in memory, not yet put anywhere. */
  private pending: LibraryDelta[] = [];
  /**
   * This tab's changes in the order they were made, until they are in the stored library. A change
   * stays while an earlier one is not, so a failed put can be followed by everything made after it.
   */
  private own = new Map<string, Own>();
  /** Bumped by Reset: work queued before it must not show its result after it. */
  private generation = 0;
  /** The stored library's reset id as this tab last saw it. */
  private epoch: string | undefined;
  /** A Reset whose write failed: the next transaction writes it first. */
  private unwritten: Library | null = null;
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
      this.latest = (await this.enqueue(() => this.readFolded())).lib;
    } catch {
      this.latest = emptyLibrary();
    }
    this.epoch = epochOf(this.latest);
    return this.latest;
  }

  close() {
    this.unlisten?.();
    this.unlisten = null;
    this.channel = null;
  }

  /** Called synchronously when the library is Reset, here or in another tab (an import stops). */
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
   * Explicit whole-library replace (Reset). It is written at once, ahead of anything already queued,
   * so queued work cannot fold a later change into the old library. Every change and import begun
   * before it, in any tab, is dropped; changes made after it are kept.
   */
  replace(lib: Library): Promise<void> {
    this.generation++;
    this.epoch = Math.random().toString(36).slice(2);
    const next: Library = { ...lib, webStudy: { schema: 1, ...(lib.webStudy ?? {}), resetId: this.epoch } };
    this.latest = next;
    this.pending = [];
    this.own.clear();
    this.unwritten = next;
    this.fireReset();
    this.emit(next);
    // Every journal entry stored before this is from before the Reset, so all of them go.
    const write = this.storage.reset(next).then(
      () => {
        if (this.unwritten === next) this.unwritten = null;
        this.channel?.post();
      },
      (e) => this.onError(e),
    );
    this.chain = Promise.all([this.chain, write]).then(
      () => undefined,
      () => undefined,
    );
    return write;
  }

  /** Save imported pages (spec 21): duplicates are checked against what is stored at that moment. */
  commitImport(pages: Page[], src: ImportSource = {}): Promise<CommitResult> {
    const gen = this.generation;
    const epoch = this.epoch;
    return this.enqueue(async () => {
      if (gen !== this.generation) throw new Error(IMPORT_STOPPED);
      await this.putsSettled();
      await this.retryFailed();
      let result: CommitResult | null = null;
      try {
        const { lib, present } = await this.transact((raw, journal) => {
          const base = fold(raw, journal);
          // Another tab Reset since this import began: stop instead of filling the library again.
          if (epochOf(base) !== epoch) throw new Error(IMPORT_STOPPED);
          result = commitPages(base, pages, src);
          return result.lib;
        });
        this.adopt(lib, gen, present);
      } catch (e) {
        if (e instanceof Error && e.message === IMPORT_STOPPED) void this.refresh();
        throw e;
      }
      return { ...result!, lib: this.latest };
    });
  }

  /** The reset id this tab is on: pass it to `commitChange` when slow work (a build) begins. */
  get resetEpoch(): string | undefined {
    return this.epoch;
  }

  /**
   * A change that must see what every tab has stored, not this tab's copy (spec 23: filing pages into
   * sets, Find more ideas). `fn` runs on the stored library inside one storage transaction, so two
   * tabs filing the same pages cannot both file them; it returns its input to change nothing. Throws
   * CHANGE_STOPPED when a Reset happened after `since` (the epoch read when the work began).
   */
  commitChange(fn: (stored: Library) => Library, since: string | undefined): Promise<Library> {
    const gen = this.generation;
    return this.enqueue(async () => {
      if (gen !== this.generation || since !== this.epoch) throw new Error(CHANGE_STOPPED);
      // This tab's earlier changes are known to be in the journal, or written first if their put failed,
      // so a failed put is never replayed over this change afterwards.
      await this.putsSettled();
      await this.retryFailed();
      try {
        const { lib, present } = await this.transact((raw, journal) => {
          const base = fold(raw, journal);
          if (epochOf(base) !== since) throw new Error(CHANGE_STOPPED);
          const next = fn(base);
          return next === base && !journal.length ? null : next;
        });
        this.adopt(lib, gen, present);
      } catch (e) {
        if (e instanceof Error && e.message === CHANGE_STOPPED) void this.refresh();
        throw e;
      }
      return this.latest;
    });
  }

  /**
   * The library as every tab has stored it, with this tab's changes made so far, read without writing
   * or showing anything (spec 29: the account backup reads it; an unchanged library must not look like
   * a change). Throws CHANGE_STOPPED when a Reset happened after `since`.
   */
  readStored(since: string | undefined): Promise<Library> {
    const gen = this.generation;
    return this.enqueue(async () => {
      if (gen !== this.generation || since !== this.epoch) throw new Error(CHANGE_STOPPED);
      await this.putsSettled();
      await this.retryFailed();
      let view: Library | null = null;
      await this.transact((raw, journal) => {
        view = fold(raw, journal);
        return null;
      });
      const stored: Library = view!;
      // Reset in this tab, or one it heard of, while the read was under way: stop too.
      if (gen !== this.generation || since !== this.epoch) throw new Error(CHANGE_STOPPED);
      if (epochOf(stored) !== since) {
        // Another tab Reset: this tab takes it in, and the caller stops.
        void this.refresh();
        throw new Error(CHANGE_STOPPED);
      }
      return stored;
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

  private fireReset() {
    for (const cb of this.resetListeners) cb();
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
      const entry: Own = { key: this.key(this.seq++), deltas: this.pending.splice(0), epoch: this.epoch, state: "inflight" };
      this.own.set(entry.key, entry);
      const put = this.storage.journal(entry.key, entry.deltas, entry.epoch).then(
        () => {
          if (entry.state === "inflight") entry.state = "landed";
          return true;
        },
        (e) => {
          // Not on disk: it goes straight into the library next, keeping its place in line.
          if (entry.state === "inflight") entry.state = "failed";
          this.onError(e);
          return false;
        },
      );
      entry.put = put;
      void this.enqueue(async () => {
        await put;
        // Any change whose put failed (this one, or an earlier one still waiting) goes in first.
        await this.retryFailed().catch((e) => this.onError(e));
        await this.foldNow();
      }).catch((e) => this.onError(e));
    });
  }

  /**
   * Runs one storage transaction and returns the journal keys it saw (those are in `lib`). Our own
   * entries that had landed but are no longer in the journal were folded by another tab. Any write
   * tells the other tabs to re-read.
   */
  private async transact(build: (raw: unknown, journal: JournalEntry[]) => Library | null) {
    let present = new Set<string>();
    let foldedElsewhere: Own[] = [];
    let wrote = false;
    let reset: Library | null = null;
    const out = await this.storage.modify((raw, journal) => {
      // Checked when the transaction runs, not when it was asked for: a Reset written before it has
      // been cleared by then, so it is not written again over another tab's later Reset.
      reset = this.unwritten;
      present = new Set(journal.map((e) => e.key));
      foldedElsewhere = [...this.own.values()].filter((e) => e.state === "landed" && !present.has(e.key));
      // A Reset whose write failed is the base, and is written now in any case.
      let next = build(reset ?? raw, journal);
      if (!next && reset) next = fold(reset, journal);
      wrote = next !== null;
      return next;
    });
    if (reset && this.unwritten === reset) this.unwritten = null;
    for (const e of foldedElsewhere) e.state = "done";
    for (const k of out.folded) {
      const e = this.own.get(k);
      if (e) e.state = "done";
    }
    this.prune();
    if (wrote) this.channel?.post();
    return { ...out, present };
  }

  /** Changes leave the list once they, and every change made before them, are stored. */
  private prune() {
    for (const [k, e] of this.own) {
      if (e.state !== "done") break;
      this.own.delete(k);
    }
  }

  /** Waits for this tab's journal puts already sent (they never reject; a failure marks the entry). */
  private async putsSettled() {
    await Promise.all([...this.own.values()].map((e) => e.put));
  }

  private firstFailed(): string | undefined {
    for (const e of this.own.values()) if (e.state === "failed") return e.key;
    return undefined;
  }

  /**
   * What to put back on top after a failed put: the failed changes, then this tab's later changes
   * limited to the records the failed ones touch. So an older change never undoes this tab's newer
   * edit of the same record and an edit never lands before its add, while another tab's newer edits
   * and deletions of other records are left alone.
   */
  private recovery(entries: Own[], whole: (e: Own) => boolean = (e) => e.state === "failed"): JournalEntry[] {
    const touched = touchedBy(entries.filter((e) => e.state === "failed").flatMap((e) => e.deltas));
    return entries.map((e) => (whole(e) ? e : { ...e, deltas: e.deltas.map((d) => restrictDelta(d, touched)).filter((d): d is LibraryDelta => d !== null) }));
  }

  /** A change whose put failed is written straight into the library (see `recovery`). */
  private async retryFailed() {
    const from = this.firstFailed();
    if (from === undefined) return;
    const gen = this.generation;
    let retried: Own[] = [];
    const { lib, folded, present } = await this.transact((raw, journal) => {
      const base = fold(raw, journal);
      retried = [...this.own.values()].filter((e) => e.key >= from && e.state !== "inflight");
      return applyAll(
        base,
        this.recovery(retried).filter((e) => e.epoch === epochOf(base)),
      );
    });
    for (const e of retried) if (e.state === "failed") e.state = "done";
    this.prune();
    this.afterFold(lib, folded, gen, present);
  }

  private async foldNow() {
    const gen = this.generation;
    const { lib, folded, present } = await this.transact((raw, journal) => (journal.length ? fold(raw, journal) : null));
    if (folded.length) this.afterFold(lib, folded, gen, present);
  }

  /** Our own folds need no re-render; another tab's entries (or a closed page's) do. */
  private afterFold(lib: Library, folded: string[], gen: number, present: Set<string>) {
    if (folded.some((k) => !this.mine(k))) this.adopt(lib, gen, present);
  }

  /** The stored library with any journal entries folded in, and the entries it includes. */
  private async readFolded(): Promise<{ lib: Library; present: Set<string> }> {
    try {
      const { lib, present } = await this.transact((raw, journal) => (journal.length ? fold(raw, journal) : null));
      return { lib, present };
    } catch (e) {
      // The fold could not be written (storage full): show it anyway and keep the journal for later.
      this.onError(e);
      let view: Library | null = null;
      const { present } = await this.transact((raw, journal) => {
        view = fold(raw, journal);
        return null;
      });
      return { lib: view!, present };
    }
  }

  /** Another tab wrote: re-read, then put our own changes that are not stored yet back on top. */
  private refresh(): Promise<void> {
    const gen = this.generation;
    return this.enqueue(async () => {
      try {
        const { lib, present } = await this.readFolded();
        this.adopt(lib, gen, present);
      } catch (e) {
        this.onError(e);
      }
    });
  }

  /** `present`: journal keys already folded into `stored`. */
  private adopt(stored: Library, gen: number, present: Set<string>) {
    // Work queued before a Reset here must not bring back what it cleared.
    if (gen !== this.generation) return;
    if (epochOf(stored) !== this.epoch) {
      // Another tab Reset: what this tab changed before it is dropped, and its import stops.
      this.generation++;
      this.epoch = epochOf(stored);
      this.pending = [];
      this.own.clear();
      this.latest = stored;
      this.fireReset();
      this.emit(stored);
      return;
    }
    // Changes not yet in what was read go back on top whole; from a failed put on, the changes
    // already stored are limited as in `recovery`.
    const from = this.firstFailed();
    const missing = (e: Own) => !(e.state === "done" || present.has(e.key));
    const own = [...this.own.values()];
    const replay = [
      ...own.filter((e) => (from === undefined || e.key < from) && missing(e)),
      ...(from === undefined ? [] : this.recovery(own.filter((e) => e.key >= from), missing)),
    ];
    this.latest = this.pending.reduce(applyDelta, applyAll(stored, replay));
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
