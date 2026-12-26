"use client";

// Connecting an assistant by signing in (spec 54.5): who asks, where it returns to and what it may do.
// This page only asks. The server checks the request when it is shown and again when it is answered, and
// says where the browser goes next. next.config.ts keeps other sites from showing it in a frame.
import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import { Suspense, useCallback, useEffect, useState, type ReactNode } from "react";
import { Loading } from "@/components/app/AppChrome";
import { SwitchRow } from "@/components/ui/SwitchRow";
import { answerConnection, askConnection, type ConnectionAsk, type ConnectionStep, type Permission } from "@/lib/auth";

const MAY: Record<Permission, { label: string; note?: string }> = {
  facts: { label: "Save facts and questions for you" },
  study: { label: "Read your pages and write lessons", note: "The company that runs it sees the pages it reads." },
};
const CANNOT = {
  unknown: "OpenStudy does not know who is asking, so nothing was connected.",
  unreachable: "We could not check who is asking just now, so try again in a minute.",
  off: "Accounts are not available right now, so nothing can be connected.",
  failed: "We could not reach OpenStudy, so nothing was connected.",
};

const Column = ({ children }: { children: ReactNode }) => <main className="mx-auto flex min-h-dvh w-full max-w-[460px] flex-col justify-center px-5 py-12">{children}</main>;

function Connect() {
  const router = useRouter();
  const request = useSearchParams().toString();
  const [ask, setAsk] = useState<ConnectionAsk | null>(null);
  const [cannot, setCannot] = useState<keyof typeof CANNOT | null>(null);
  const [back, setBack] = useState<URL | null>(null);
  const [off, setOff] = useState<Permission[]>([]);
  const [answering, setAnswering] = useState(false);
  const [msg, setMsg] = useState("");

  const next = useCallback(
    (step: ConnectionStep) => {
      if ("to" in step) window.location.replace(step.to);
      else if ("signedOut" in step) router.replace(`/app/signin?mode=signin&next=${encodeURIComponent(`/app/connect?${request}`)}`);
      else if ("ask" in step) setAsk(step.ask);
      else setCannot(step.cannot);
    },
    [router, request],
  );
  useEffect(() => {
    let live = true;
    void askConnection(request).then((step) => {
      if (!live) return;
      // Something is wrong with the request, and its own app should hear what. Only when the person presses:
      // a link to this page must not be a way to send somebody to a site they never chose.
      if ("to" in step) setBack(new URL(step.to));
      else next(step);
    });
    return () => {
      live = false;
    };
  }, [request, next]);

  const answer = async (allow: Permission[]) => {
    setAnswering(true);
    setMsg("");
    const step = await answerConnection(request, allow);
    // Not answered: the question stays, to press again.
    if ("cannot" in step && step.cannot === "failed") {
      setAnswering(false);
      return setMsg("That did not go through. Try again.");
    }
    next(step);
  };

  if (back)
    return (
      <Column>
        <p className="text-[17px] break-words">The app at {back.host} asked in a way OpenStudy cannot answer, so nothing was connected.</p>
        <a className="btn btn-block mt-8" href={back.href}>
          Go back to it
        </a>
        <Link className="btn btn-ghost btn-block mt-1 text-blue" href="/app">
          Home
        </Link>
      </Column>
    );
  if (cannot)
    return (
      <Column>
        <p className="text-[17px]">{CANNOT[cannot]}</p>
        <Link className="btn btn-block mt-8" href="/app">
          Home
        </Link>
      </Column>
    );
  if (!ask) return <Loading />;
  const allow = ask.scopes.filter((s) => !off.includes(s));
  return (
    <Column>
      <h1 className="text-[30px] font-black leading-tight tracking-tight break-words">Connect {ask.name}</h1>
      <p className="mt-2 text-[17px] text-muted">
        It returns to <span className="text-ink break-words">{ask.returnsTo}</span>
        {ask.thisComputer ? ", an app on this computer. Allow it only if you started this yourself." : "."}
      </p>
      <div className="mt-9 grid gap-6">
        {ask.scopes.map((s) => (
          <SwitchRow key={s} {...MAY[s]} on={!off.includes(s)} disabled={answering} onChange={(on) => setOff(on ? off.filter((x) => x !== s) : [...off, s])} />
        ))}
      </div>
      <div className="mt-10 grid gap-1">
        <button className="btn btn-block" disabled={answering || !allow.length} onClick={() => void answer(allow)}>
          {answering ? "One moment..." : "Allow"}
        </button>
        <button className="btn btn-ghost btn-block text-blue" disabled={answering} onClick={() => void answer([])}>
          Not now
        </button>
      </div>
      <p className="mt-3 min-h-6 text-center text-[16px] font-semibold text-red" role="status">
        {msg}
      </p>
    </Column>
  );
}

export default function ConnectPage() {
  return (
    <Suspense fallback={<Loading />}>
      <Connect />
    </Suspense>
  );
}
