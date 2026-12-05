"use client";

// Remember from your assistant (spec 43): the account's assistant key, made, shown once, replaced or
// removed here. An assistant connected with it saves facts the user asks about to Looked Up.
import { useEffect, useState } from "react";
import { assistantKeyInfo, makeAssistantKey, removeAssistantKey, type AssistantKey } from "@/lib/auth";

const day = (iso: string) => new Date(iso).toLocaleDateString("en-US", { month: "long", day: "numeric", year: "numeric" });

function Copyable({ label, text }: { label: string; text: string }) {
  const [copied, setCopied] = useState(false);
  const copy = () =>
    void navigator.clipboard.writeText(text).then(
      () => {
        setCopied(true);
        setTimeout(() => setCopied(false), 2000);
      },
      () => setCopied(false),
    );
  return (
    <div className="mt-2">
      <code className="block break-all rounded-[12px] bg-paper px-3 py-2.5 font-mono text-[16px] leading-snug">{text}</code>
      <button className="btn btn-secondary btn-sm mt-2" onClick={copy}>
        {copied ? "Copied" : label}
      </button>
    </div>
  );
}

export function AssistantSection() {
  const [info, setInfo] = useState<AssistantKey | null | "failed" | undefined>(undefined);
  const [fresh, setFresh] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [confirmNew, setConfirmNew] = useState(false);
  const [msg, setMsg] = useState("");
  useEffect(() => {
    let live = true;
    void assistantKeyInfo().then((i) => live && setInfo(i));
    return () => {
      live = false;
    };
  }, []);

  const url = `${window.location.origin}/api/remember`;
  const make = async () => {
    setBusy(true);
    setMsg("");
    const key = await makeAssistantKey();
    setBusy(false);
    setConfirmNew(false);
    if (!key) return setMsg("We could not make a key. Try again.");
    setFresh(key);
    setInfo({ createdAt: new Date().toISOString(), lastUsedAt: null });
  };
  const remove = async () => {
    setBusy(true);
    const ok = await removeAssistantKey();
    setBusy(false);
    if (!ok) return setMsg("We could not remove the key. Try again.");
    setFresh(null);
    setInfo(null);
    setMsg("Key removed. Assistants using it can no longer save to OpenStudy.");
  };

  return (
    <section className="mt-9">
      <h2 className="mb-3 text-[20px] font-black">Your assistant</h2>
      <div className="rounded-[16px] bg-shelf p-4">
        <p className="text-[18px] font-extrabold">Learn what you ask your AI</p>
        <p className="mt-1 text-[16px] font-semibold text-muted">
          Connect Claude Code, Codex, Cursor or another assistant that takes MCP servers. When you ask it something worth knowing, it saves the question and the answer to Looked
          Up, and you are quizzed on it from the next day.
        </p>

        {info === undefined && <p className="mt-3 text-[16px] font-semibold text-muted">Checking your key...</p>}
        {info === "failed" && <p className="mt-3 text-[16px] font-semibold text-muted">We could not check your key right now.</p>}

        {fresh && (
          <div className="mt-4">
            <p className="text-[16px] font-bold">Your key. Copy it now: it is shown only this once.</p>
            <Copyable label="Copy key" text={fresh} />
            <p className="mt-4 text-[16px] font-bold">For Claude Code, run this in Terminal (it replaces an older OpenStudy key):</p>
            <Copyable
              label="Copy command"
              text={`claude mcp remove --scope local openstudy 2>/dev/null; claude mcp remove --scope user openstudy 2>/dev/null; claude mcp add --transport http --scope user openstudy ${url} --header "Authorization: Bearer ${fresh}"`}
            />
            <p className="mt-4 text-[16px] font-semibold text-muted">
              For another assistant, add an MCP server at {url} with the header Authorization: Bearer and your key. The key can only add facts to your Looked Up, never read
              anything.
            </p>
          </div>
        )}

        {info && info !== "failed" && !fresh && (
          <p className="mt-3 text-[16px] font-semibold">
            Key made {day(info.createdAt)}. {info.lastUsedAt ? `Last used ${day(info.lastUsedAt)}.` : "Not used yet."}
          </p>
        )}

        {msg && <p className="mt-3 text-[16px] font-semibold text-muted">{msg}</p>}

        {info !== undefined && info !== "failed" && (
          <div className="mt-4 flex flex-col gap-1">
            {!info ? (
              <button className="btn btn-block" disabled={busy} onClick={() => void make()}>
                {busy ? "Making key..." : "Create key"}
              </button>
            ) : !confirmNew ? (
              <>
                <button className="btn btn-ghost btn-block" disabled={busy} onClick={() => setConfirmNew(true)}>
                  New key
                </button>
                <button className="btn btn-ghost btn-block !text-red" disabled={busy} onClick={() => void remove()}>
                  Remove key
                </button>
              </>
            ) : (
              <div className="rounded-[14px] bg-paper p-4">
                <p className="text-[16px] font-semibold">A new key replaces this one. Assistants using the old key stop saving until you give them the new one.</p>
                <div className="mt-3 flex gap-2">
                  <button className="btn btn-sm" disabled={busy} onClick={() => void make()}>
                    Make new key
                  </button>
                  <button className="btn btn-secondary btn-sm" onClick={() => setConfirmNew(false)}>
                    Keep it
                  </button>
                </div>
              </div>
            )}
          </div>
        )}
      </div>
    </section>
  );
}
