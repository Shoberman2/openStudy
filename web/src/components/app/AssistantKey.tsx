"use client";

// Your assistants. Remember from your assistant (spec 43): the account's assistant key, made, shown once,
// replaced or removed here. An assistant connected with it saves facts the user asks about to Looked Up,
// and once its owner turns that on, reads their pages and writes lessons (spec 54.4). Below it, the
// assistants connected by signing in (spec 54.5).
import { useEffect, useState } from "react";
import { SwitchRow } from "@/components/ui/SwitchRow";
import { assistantKeyInfo, connectedAssistants, disconnectAssistant, letKeyStudy, makeAssistantKey, removeAssistantKey, type AssistantKey, type ConnectedAssistant } from "@/lib/auth";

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
    setInfo({ createdAt: new Date().toISOString(), lastUsedAt: null, canStudy: false });
  };
  const letStudy = async (canStudy: boolean) => {
    if (!info || info === "failed") return;
    // One at a time: of two saves on their way, the older one could arrive last.
    setBusy(true);
    setMsg("");
    setInfo({ ...info, canStudy });
    if (!(await letKeyStudy(canStudy))) {
      setMsg("We could not save that. Try again.");
      // It may have been saved all the same: the server says what the key may do now.
      setInfo(await assistantKeyInfo().catch(() => "failed" as const));
    }
    setBusy(false);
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
      <h2 className="mb-3 text-[20px] font-black">Your assistants</h2>
      <div className="rounded-[16px] bg-shelf p-4">
        <p className="text-[18px] font-extrabold">Learn what you ask your AI</p>
        <p className="mt-1 text-[16px] font-semibold text-muted">
          Connect Claude Code, Codex, Cursor or another assistant that takes MCP servers. When you ask it a question to learn something, it saves a short version of the question
          and its answer to Looked Up, and you are quizzed on it from the next day.
        </p>

        {info === undefined && <p className="mt-3 text-[16px] font-semibold text-muted">Checking your key...</p>}
        {info === "failed" && <p className="mt-3 text-[16px] font-semibold text-muted">We could not check your key right now.</p>}

        {fresh && (
          <div className="mt-4">
            <p className="text-[16px] font-bold">Your key. Copy it now: it is shown only this once.</p>
            <Copyable label="Copy key" text={fresh} />
            <p className="mt-4 text-[16px] font-bold">For Claude Code, run this in Terminal:</p>
            <Copyable
              label="Copy command"
              text={`claude mcp remove --scope local openstudy 2>/dev/null; claude mcp remove --scope user openstudy 2>/dev/null; claude mcp add --transport http --scope user openstudy ${url} --header "Authorization: Bearer ${fresh}"`}
            />
            <p className="mt-4 text-[16px] font-semibold text-muted">
              For another assistant, add an MCP server at {url} with the header Authorization: Bearer and your key.{" "}
              {info && info !== "failed" && info.canStudy
                ? "The key can add facts to your Looked Up, read your pages and write lessons."
                : "The key can only add facts to your Looked Up, never read anything."}
            </p>
          </div>
        )}

        {info && info !== "failed" && !fresh && (
          <p className="mt-3 text-[16px] font-semibold">
            Key made {day(info.createdAt)}. {info.lastUsedAt ? `Last used ${day(info.lastUsedAt)}.` : "Not used yet."}
          </p>
        )}

        {info && info !== "failed" && (
          <div className="mt-4">
            <SwitchRow
              on={info.canStudy}
              disabled={busy}
              onChange={(on) => void letStudy(on)}
              label="Can read your pages and write lessons"
              note="The company that runs it sees the pages it reads."
            />
          </div>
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
                <p className="text-[16px] font-semibold">
                  A new key replaces this one. Assistants using the old key stop saving until you give them the new one.
                  {info.canStudy && " The new one only saves facts until you let it read your pages too."}
                </p>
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

      <div className="mt-4 rounded-[16px] bg-shelf p-4">
        <p className="text-[18px] font-extrabold text-balance">Connect ChatGPT, Claude or another app</p>
        <p className="mt-1 text-[16px] font-semibold text-muted">
          Add this address as a connector or MCP server in the app&apos;s settings. It sends you here to sign in, and you choose what it may do.
        </p>
        <Copyable label="Copy address" text={`${window.location.origin}/mcp`} />
        <Connected />
      </div>
    </section>
  );
}

/** The assistants connected by signing in, each with a way out. Nothing when there are none. */
function Connected() {
  const [list, setList] = useState<ConnectedAssistant[] | "failed">([]);
  const [asking, setAsking] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    let live = true;
    void connectedAssistants().then((l) => live && setList(l));
    return () => {
      live = false;
    };
  }, []);
  if (list === "failed") return <p className="mt-4 text-[16px] font-semibold text-muted">We could not check which assistants are connected right now.</p>;
  if (!list.length) return null;

  const disconnect = async (id: string) => {
    setBusy(true);
    setFailed(false);
    const ok = await disconnectAssistant(id);
    setBusy(false);
    if (!ok) return setFailed(true);
    setAsking(null);
    setList(list.filter((a) => a.id !== id));
  };
  return (
    <ul className="mt-6 grid gap-5">
      {list.map((a) => (
        <li key={a.id}>
          <div className="flex items-start justify-between gap-4">
            <div className="min-w-0">
              <p className="break-words text-[17px] font-bold">{a.name}</p>
              <p className="text-[16px] font-semibold text-muted">{a.lastUsedAt ? `Last used ${day(a.lastUsedAt)}` : "Not used yet"}</p>
            </div>
            {asking !== a.id && (
              <button
                className="-mr-2 min-h-11 shrink-0 cursor-pointer rounded-[12px] px-2 text-[16px] font-bold text-muted hover:text-ink focus-visible:outline-3 focus-visible:outline-blue"
                aria-label={`Disconnect ${a.name}`}
                onClick={() => (setAsking(a.id), setFailed(false))}
              >
                Disconnect
              </button>
            )}
          </div>
          {asking === a.id && (
            <div className="mt-3 rounded-[14px] bg-paper p-4">
              <p className="text-[16px] font-semibold">
                {failed ? "We could not disconnect it. Try again." : `${a.name} loses access right away. What it saved stays.`}
              </p>
              <div className="mt-3 flex gap-2">
                <button className="btn btn-red btn-sm" disabled={busy} onClick={() => void disconnect(a.id)}>
                  Disconnect
                </button>
                <button className="btn btn-secondary btn-sm" onClick={() => setAsking(null)}>
                  Keep it
                </button>
              </div>
            </div>
          )}
        </li>
      ))}
    </ul>
  );
}
