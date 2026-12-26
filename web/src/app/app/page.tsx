"use client";

// Home (spec 17.2): today's queue on top, one action to start it, then the study sets as plain rows.
import { Flame } from "lucide-react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect } from "react";
import { currentLesson, openTopics, projectLessons } from "@/engine/library";
import { LOOKED_UP_ID, lookedUpFacts } from "@/engine/lookup";
import { bySpot } from "@/engine/spots";
import type { Library, Project } from "@/engine/types";
import { useAccount } from "@/lib/account";
import { buildPlan } from "@/engine/plan";
import { buildPractice } from "@/engine/session";
import { useLibrary } from "@/lib/store";
import { useLocalDay } from "@/lib/use-local-day";
import { sortablePages } from "@/engine/triage";
import { streakOf, type Streak } from "@/engine/streak";
import { AppHeader, Loading, Page } from "@/components/app/AppChrome";
import { FeasibilityNotice, PlanRow, itemHref } from "@/components/app/PlanRows";
import { AskDewey } from "@/components/app/Dewey";
import { BooksMeet } from "@/components/app/BooksMeet";

const shortDate = (day: string) => {
  const [y, m, d] = day.split("-").map(Number);
  return new Date(y, m - 1, d).toLocaleDateString("en-US", { month: "short", day: "numeric" });
};

export default function Home() {
  const { lib, ready, update } = useLibrary();
  const router = useRouter();
  const now = useLocalDay();

  useEffect(() => {
    if (ready && !lib.profile.onboarded) router.replace("/app/welcome");
  }, [ready, lib.profile.onboarded, router]);

  if (!ready || !lib.profile.onboarded) return <Loading />;

  const inbox = sortablePages(lib).length;
  const projects = lib.projects.slice().sort((a, b) => a.createdAt.localeCompare(b.createdAt));
  const plan = projects.length ? buildPlan(lib, now) : null;
  const today = plan?.days[0];
  // A due review whose cards yield no playable question would open "Nothing due" and stay on Today.
  const projectTypes = new Map(lib.projects.map((p) => [p.id, p.type]));
  const reviewPlayable = !!today?.items.some((it) => it.kind === "review" && !it.done) && buildPractice(lib.cards, now, () => 0.5, 12, { projectTypes }).length > 0;
  const items = today?.items.filter((it) => it.kind !== "review" || it.done || reviewPlayable) ?? [];
  const open = items.filter((it) => !it.done);
  const testToday = items.some((it) => it.kind === "test" && !it.done);
  const planned = Math.round(today?.items.reduce((s, x) => s + x.minutes, 0) ?? 0);
  const over = Math.round(today?.overBy ?? 0);
  const streak = streakOf(lib, now);

  return (
    <>
      <AppHeader />
      <Page>
        {inbox > 0 && (
          <Link href="/app/sort" className="mb-8 flex items-center gap-4 rounded-[16px] bg-shelf p-4 no-underline hover:bg-[var(--line)]">
            <span className="flex-1 font-extrabold">
              {inbox} page{inbox === 1 ? "" : "s"} to sort
            </span>
            <span className="text-[16px] font-extrabold text-blue">Sort</span>
          </Link>
        )}

        {today && items.length > 0 ? (
          <section aria-label="Today">
            <h1 className="text-[32px] font-black leading-tight tracking-tight">Today</h1>
            <p className="mt-1 text-[16px] text-muted">
              About {planned} min of your {today.budget} min
              {over > 0 ? (testToday ? `. Over by ${over} min to stay on track for your exam.` : `. Over by ${over} min.`) : "."}
            </p>
            <StreakLine streak={streak} />
            <ul className="mt-4 grid grid-cols-1 gap-1">
              {items.map((it, i) => (
                <PlanRow key={i} item={it} lib={lib} />
              ))}
            </ul>
            {open.length > 0 ? (
              <Link href={itemHref(open[0])} className="btn btn-block mt-5">
                Start today&apos;s practice
              </Link>
            ) : (
              <p className="mt-5 font-extrabold text-green">Done for today.</p>
            )}
            <Link href="/app/plan" className="mt-3 block text-center text-[16px] font-bold text-muted hover:text-ink">
              See the week
            </Link>
          </section>
        ) : projects.length === 0 ? (
          <section className="pt-6 text-center" aria-label="Get started">
            <h1 className="text-[32px] font-black leading-tight tracking-tight">Add Your Notes</h1>
            <p className="mx-auto mt-2 max-w-[420px] text-[17px] text-muted">Class notes, slides, PDFs or a photo of the whiteboard. You will be answering questions in a minute.</p>
            <Link href="/app/import" className="btn btn-block mx-auto mt-6 max-w-[360px]">
              Add notes
            </Link>
            <Link href="/app/remember" className="mt-4 inline-block text-[16px] font-extrabold text-blue hover:underline">
              Remember a fact
            </Link>
          </section>
        ) : null}

        {plan?.feasibility.map((f) => (
          <div key={f.projectId} className="mt-6">
            <FeasibilityNotice
              title={f.title}
              goalDate={f.goalDate}
              minutes={f.neededMinutes}
              onUse={() => update((l) => ({ ...l, projects: l.projects.map((p) => (p.id === f.projectId ? { ...p, minutesPerDay: f.neededMinutes } : p)) }))}
            />
          </div>
        ))}

        {projects.length > 0 && !(today && items.length > 0) && <StreakLine streak={streak} />}

        <BooksMeet lib={lib} update={update} />

        {projects.length > 0 && (
          <>
            {/* Books, classes and courses, and everything else, each in its own spot (spec 50). */}
            {bySpot(projects).map((spot) => (
              <section key={spot.type} className="mt-12" aria-label={spot.title}>
                <h2 className="text-[22px] font-black">{spot.title}</h2>
                {spot.projects.length > 0 ? (
                  <ul className="mt-3 grid grid-cols-1 gap-1">
                    {spot.projects.map((p) => (
                      <SetRow key={p.id} p={p} lib={lib} />
                    ))}
                  </ul>
                ) : (
                  <p className="mt-2 px-3 text-[16px] text-muted">{spot.empty}</p>
                )}
              </section>
            ))}
            <div className="mt-6 flex flex-wrap gap-x-6 gap-y-2 px-3">
              <Link href="/app/import" className="text-[16px] font-extrabold text-blue hover:underline">
                Add notes
              </Link>
              <Link href="/app/remember" className="text-[16px] font-extrabold text-blue hover:underline">
                Remember a fact
              </Link>
            </div>
            <SaveToAccount own={projects.some((p) => !p.sample)} />
          </>
        )}

        {projects.length > 0 && <AskDewey lib={lib} update={update} />}
      </Page>
    </>
  );
}

/** One set on Home: its title and a line about it. Looked Up (spec 19) lists facts and opens its own page. */
function SetRow({ p, lib }: { p: Project; lib: Library }) {
  const lessons = projectLessons(lib, p.id);
  const next = currentLesson(openTopics(lib, lessons));
  const facts = p.id === LOOKED_UP_ID ? lookedUpFacts(lib).length : 0;
  const meta =
    p.id === LOOKED_UP_ID
      ? [`${facts} fact${facts === 1 ? "" : "s"}`]
      : [`${lessons.length} topic${lessons.length === 1 ? "" : "s"}`, p.goalDate ? `Exam ${shortDate(p.goalDate)}` : null, next ? `Next up: ${next.title}` : null].filter(Boolean);
  return (
    <li>
      <Link href={p.id === LOOKED_UP_ID ? "/app/remember" : `/app/p/${p.id}`} className="block rounded-[14px] px-3 py-3 no-underline hover:bg-shelf">
        <span className="block truncate text-[18px] font-extrabold">{p.title}</span>
        <span className="block truncate text-[15px] text-muted">{meta.join(" · ")}</span>
      </Link>
    </li>
  );
}

/**
 * Signed out with sets of your own (spec 50): the library is only in this browser, which can clear it,
 * so Home says so once, quietly, with the way to keep it in an account.
 */
function SaveToAccount({ own }: { own: boolean }) {
  const { account } = useAccount();
  if (!own || !account || account.billing !== "on" || account.signedIn) return null;
  return (
    <p className="mt-8 px-3 text-[16px] text-muted">
      Your library is only in this browser.{" "}
      <Link href="/app/signin?next=%2Fapp" className="font-extrabold text-blue hover:underline">
        Save it to your account
      </Link>
    </p>
  );
}

/**
 * The kind streak on Home (spec 27): a quiet line, only while there is a streak to keep. Missing a day
 * never shows a warning; a missed yesterday says it is repaired for free by studying today.
 */
function StreakLine({ streak }: { streak: Streak }) {
  if (!streak.current) return null;
  const days = `${streak.current}-day streak.`;
  const text = streak.studiedToday ? days : streak.repairReady ? `${days} You missed yesterday. Study today and it is repaired for free.` : `${days} Study today to keep it going.`;
  return (
    <p className="mt-2 flex items-start gap-1.5 text-[16px] font-bold">
      <Flame size={18} strokeWidth={2.75} className="mt-[3px] flex-none text-yellow" aria-hidden />
      <span>{text}</span>
    </p>
  );
}
