"use client";

import { RefreshCw } from "lucide-react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useCallback, useEffect, useRef, useState } from "react";
import type { Exercise } from "@/engine/exercises";
import { addedExercise, bringBack, linkCard } from "@/engine/drill-written";
import { buildConnection, buildPractice, nextDueDate } from "@/engine/session";
import { shownLinks } from "@/engine/study";
import type { Grade } from "@/engine/types";
import { relativeTime } from "@/engine/util";
import { applyGrades, finishPractice, withCelebration } from "@/lib/actions";
import { rememberedCards, type Celebration } from "@/engine/celebrate";
import { useLibrary } from "@/lib/store";
import { useDrillLog } from "@/lib/drill-log";
import { sourceOf, useWrittenLog } from "@/lib/written-drill";
import { streakOf } from "@/engine/streak";
import { freeCards, freeToStudy } from "@/engine/lookup";
import { PlusGate } from "@/components/app/PlusGate";
import { Paywall } from "@/components/app/Paywall";
import { SignInForSaved } from "@/components/app/SignInForSaved";
import { BackHeader, Loading, Page } from "@/components/app/AppChrome";
import { SessionPlayer, type SessionSummary } from "@/components/exercise/SessionPlayer";
import { SessionComplete } from "@/components/exercise/SessionComplete";

/** Without Plus and nothing free due: the paywall, once the gate has heard that Plus is for sale (spec 24, 49). */
function NothingFreeDue({ forSale }: { forSale: boolean | null }) {
  const router = useRouter();
  const here = typeof window === "undefined" ? "/app/practice" : window.location.pathname + window.location.search;
  return <Page>{forSale ? <Paywall from="practice" returnTo={here} onClose={() => router.replace("/app")} /> : <Loading />}</Page>;
}

/** `freeOnly`: review the cards of the free sets alone (without Plus; spec 49), with the gate's sale answer. */
function PracticePageSession({ freeOnly = false, forSale = null }: { freeOnly?: boolean; forSale?: boolean | null }) {
  const { lib, ready, update } = useLibrary();
  const router = useRouter();
  // `back`: where the drill leads when it is over, Home or the set whose blank page it came from.
  const [begun, setBegun] = useState<{ exercises: Exercise[]; back: string } | null>(null);
  const exercises = begun?.exercises ?? null;
  const back = begun?.back ?? "/app";
  const [done, setDone] = useState<{ xp: number; s: SessionSummary; celebration: Celebration | null } | null>(null);
  const built = useRef(false);
  // The drill's cards, and those already remembered when it began (spec 28).
  const drillCards = useRef<{ ids: string[]; remembered: Set<string> }>({ ids: [], remembered: new Set() });
  // The library's reset id when the drill began: after a Reset in any tab, its finish saves nothing (spec 21).
  const began = useRef<string | undefined>(undefined);
  const drill = useDrillLog(update);
  const written = useWrittenLog(update);

  useEffect(() => {
    if (!ready || built.current) return;
    built.current = true;
    began.current = lib.webStudy?.resetId;
    // "Practice both" from a connection on Home (spec 10.8).
    const q = new URLSearchParams(window.location.search);
    const a = q.get("a");
    const b = q.get("b");
    // One connection's own question, from Home (spec 54.6).
    const link = q.get("link");
    // Themes a blank page did not bring back: their open questions (spec 54.6).
    const recalled = q.get("recall")?.split(",").filter(Boolean) ?? [];
    // Class and other study sets use the drill rules (spec 17.1), books keep theirs.
    const projectTypes = new Map(lib.projects.map((p) => [p.id, p.type]));
    // Cards studied since proof of recall began are asked from memory in a review (spec 26).
    const recall = new Set(Object.keys(lib.webStudy?.exposures ?? {}));
    // Without Plus, the free sets' cards; what ties two sets together needs both of them free, as on the iPhone (spec 49).
    const meets = link ? shownLinks(lib).find((x) => x.id === link) : undefined;
    const pair: [string, string] | undefined = a && b ? [a, b] : meets ? [meets.from.id, meets.to.id] : undefined;
    const cards = freeOnly ? freeCards(lib, pair) : lib.cards;
    const asked = link ? linkCard(cards, link) : undefined;
    const ex = link
      ? asked
        ? [addedExercise(asked)]
        : []
      : recalled.length
        ? bringBack(cards, recalled)
        : a && b
          ? buildConnection(a, b, cards, new Date(), Math.random, 10, { projectTypes })
          : buildPractice(cards, new Date(), Math.random, 12, { projectTypes, recall });
    const from = lib.lessons.find((l) => l.id === recalled[0])?.projectId;
    setBegun({ exercises: ex, back: from ? `/app/p/${from}` : "/app" });
    const ids = ex.flatMap((e) => e.cardIds);
    drillCards.current = { ids, remembered: rememberedCards(lib, ids) };
    drill.start(ex, lib, { kind: link || (a && b) ? "connection" : "review" });
  }, [ready, lib, drill, freeOnly]);

  const sourceFor = useCallback((ex: Exercise) => sourceOf(lib, ex), [lib]);
  const onGraded = useCallback((g: Record<string, Grade>) => update((l) => applyGrades(l, g)), [update]);
  const onFinish = useCallback(
    (s: SessionSummary) => {
      const count = new Set(exercises?.flatMap((e) => e.cardIds)).size;
      // One clock read for the pilot log, the finish and its moment, so midnight cannot split them.
      const now = new Date();
      const { xp, session, run } = drill.finish(now);
      let celebration: Celebration | null = null;
      update((l) => {
        if (l.webStudy?.resetId !== began.current) return l;
        const out = withCelebration(l, finishPractice(l, s, count, xp, now), { rememberedBefore: drillCards.current.remembered, cardIds: drillCards.current.ids, now, session, run });
        celebration = out.celebration;
        return out.lib;
      });
      setDone({ xp, s, celebration });
    },
    [update, exercises, drill],
  );

  if (!ready || !exercises) return <Loading />;
  if (done) {
    return (
      <SessionComplete
        title="Review done"
        accuracy={done.s.accuracy}
        seconds={done.s.seconds}
        xp={done.xp}
        asked={done.s.asked}
        fromMemory={done.s.fromMemory}
        streak={streakOf(lib)}
        celebration={done.celebration}
        onContinue={() => router.push(back)}
      />
    );
  }
  // Without Plus, nothing due in the free sets: the paywall, as before (spec 49).
  if (!exercises.length && freeOnly) return <NothingFreeDue forSale={forSale} />;
  if (!exercises.length) {
    const next = nextDueDate(lib.cards);
    // What an assistant saved can come in from the account after this page looked (spec 55). Only Home knows if it is
    // still due: what other devices answered waits while Practice is open (spec 54.4).
    const due = buildPractice(lib.cards, new Date(), () => 0.5, 12, { projectTypes: new Map(lib.projects.map((p) => [p.id, p.type])) }).length > 0;
    return (
      <>
        <BackHeader href="/app" title="Practice" />
        <Page>
          <div className="py-14 text-center">
            <span className="mx-auto flex h-16 w-16 items-center justify-center rounded-full bg-blue-soft text-blue">
              <RefreshCw size={30} strokeWidth={2.75} />
            </span>
            <h1 className="mt-5 text-[26px] font-black">{due ? "Your quiz may be ready." : "Nothing due."}</h1>
            <p className="mt-1 text-muted">{due ? "Home shows what is due now." : next ? `Your next review is ${relativeTime(next)}.` : "Finish a lesson and its cards come back here for review."}</p>
            <Link href="/app" className="btn mt-7">
              Back home
            </Link>
            <SignInForSaved />
          </div>
        </Page>
      </>
    );
  }
  return <SessionPlayer exercises={exercises} sourceFor={sourceFor} onGraded={onGraded} onAttempt={drill.attempt} onSource={drill.source} {...written} onFinish={onFinish} onClose={() => router.push(back)} />;
}

/**
 * Review mixes cards from every project, so it needs OpenStudy Plus once you have your own (spec 11.5).
 * Without Plus it reviews the cards due in the free sets (the samples and Looked Up) first (spec 49).
 */
export default function PracticePage() {
  const { lib, ready } = useLibrary();
  if (!ready) return <Loading />;
  return (
    <PlusGate locked={lib.projects.some((p) => !freeToStudy(p))} from="practice" free={(forSale) => <PracticePageSession key="free" freeOnly forSale={forSale} />}>
      <PracticePageSession key="all" />
    </PlusGate>
  );
}
