"use client";

// Save from Apple Books (spec 20). Two fast ways in, both straight to the inbox with no extra tap:
// the Shortcut opens /app/excerpt#t=<text> (the fragment never reaches the server), or paste here.
import Link from "next/link";
import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import { excerptFromHash, saveExcerpts } from "@/engine/excerpt";
import { inboxPages } from "@/engine/library";
import type { Page as LibPage } from "@/engine/types";
import { useLibrary } from "@/lib/store";
import { BackHeader, Loading, Page } from "@/components/app/AppChrome";

type Result = { added: LibPage[]; duplicates: number };

// The Shortcut opens one fixed address, so a preview build hands out the copy that opens the preview.
const PRODUCTION = "openstudy-psi.vercel.app";
const shortcutHref = (host: string) => `/shortcuts/${encodeURIComponent(host === PRODUCTION ? "Save to OpenStudy" : "Save to OpenStudy Preview")}.shortcut`;

const snippet = (s: string) => (s.length > 220 ? `${s.slice(0, 217).trimEnd()}...` : s);

export default function ExcerptPage() {
  const { lib, ready, update } = useLibrary();
  const [text, setText] = useState("");
  const [result, setResult] = useState<Result | null>(null);
  const host = useSyncExternalStore(
    () => () => {},
    () => window.location.host,
    () => PRODUCTION,
  );

  const save = (raw: string, via: "link" | "paste") => {
    let r: Result = { added: [], duplicates: 0 };
    update((l) => {
      const s = saveExcerpts(l, raw, via);
      r = { added: s.added, duplicates: s.duplicates };
      return s.lib;
    });
    setResult(r);
    setText("");
  };

  // A Shortcut link saves on arrival, and again when Safari reuses an open tab (only the hash changes).
  // The text is cleared from the address bar right away, so each link saves once.
  const saveRef = useRef(save);
  useEffect(() => {
    saveRef.current = save;
  });
  useEffect(() => {
    if (!ready) return;
    const consume = () => {
      const t = excerptFromHash(window.location.hash);
      if (!t) return;
      window.history.replaceState(null, "", window.location.pathname);
      saveRef.current(t, "link");
    };
    consume();
    window.addEventListener("hashchange", consume);
    return () => window.removeEventListener("hashchange", consume);
  }, [ready]);

  if (!ready) return <Loading />;
  const toSort = inboxPages(lib).length;
  const first = result?.added[0];

  return (
    <>
      <BackHeader href="/app/import" />
      <Page>
        <h1 className="text-[32px] font-black leading-tight tracking-tight">Save From Apple Books</h1>

        <div className="mt-5 min-h-[28px]" aria-live="polite" data-testid="excerpt-result">
          {result &&
            (first ? (
              <div className="anim-fade rounded-[16px] bg-shelf px-4 py-3">
                <p className="font-extrabold text-green">
                  {result.added.length === 1 ? "Saved to your inbox" : `Saved ${result.added.length} excerpts to your inbox`}
                </p>
                {first.suggestedTitle && (
                  <p className="mt-1 text-[16px] font-bold">
                    {first.suggestedTitle}
                    {first.suggestedAuthor ? <span className="font-normal text-muted"> · {first.suggestedAuthor}</span> : null}
                  </p>
                )}
                <p className="mt-1 text-[16px] text-muted">{snippet(first.text)}</p>
              </div>
            ) : result.duplicates ? (
              <p className="font-bold text-muted">Already in your inbox.</p>
            ) : (
              <p className="font-bold text-muted">Nothing to save. Copy some text in Books first.</p>
            ))}
        </div>

        <textarea
          className="input mt-3 min-h-[120px] !font-normal !text-[17px] leading-relaxed"
          placeholder="Paste an excerpt"
          aria-label="Excerpt"
          autoFocus
          value={text}
          onPaste={(e) => {
            const pasted = e.clipboardData.getData("text/plain");
            if (!pasted.trim()) return;
            e.preventDefault();
            save(pasted, "paste");
          }}
          onChange={(e) => {
            setText(e.target.value);
            setResult(null);
          }}
        />
        {text.trim() && (
          <button className="btn btn-block mt-3" onClick={() => save(text, "paste")}>
            Save excerpt
          </button>
        )}
        <p className="mt-2 text-[16px] text-muted">Pasting saves it. The book title and author come along.</p>

        {toSort > 0 && (
          <Link href="/app/sort" className="mt-6 inline-block text-[16px] font-extrabold text-blue hover:underline">
            Sort {toSort} page{toSort === 1 ? "" : "s"}
          </Link>
        )}

        <section className="mt-12" aria-label="Share from Books">
          <h2 className="text-[22px] font-black">Share From Books</h2>
          <p className="mt-2 text-[16px] text-muted">
            Add the Shortcut once. Then select text in Books, tap Share, and tap Save to OpenStudy. It opens here and saves.
          </p>
          <a href={shortcutHref(host)} download className="btn btn-secondary mt-4 inline-flex">
            Get the Shortcut
          </a>
          <p className="mt-6 text-[16px] text-muted">On a Mac, copy in Books, come back to this page and press Command V.</p>
        </section>
      </Page>
    </>
  );
}
