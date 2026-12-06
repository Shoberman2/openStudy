import { existsSync } from "node:fs";
import path from "node:path";
import { ArrowRight, ArrowDown, Smartphone } from "lucide-react";
import type { Metadata } from "next";
import Link from "next/link";
import { Logo } from "@/components/ui/basics";
import { HeroDemo, QuotesDemo } from "@/components/landing/Demos";
import { IPhoneFrame, PlanVisual, ShelfVisual, SourcesStack } from "@/components/landing/Visuals";
import { paymentsEnabled } from "@/lib/server/billing";

export const dynamic = "force-static";

// The landing page's own title (spec 45); other pages keep the site title from the layout.
export const metadata: Metadata = {
  title: "OpenStudy: anything you want to learn, turned into lessons, a book and slides",
};

function shot(name: string): string | null {
  return existsSync(path.join(process.cwd(), "public", name)) ? `/${name}` : null;
}

function Arrow() {
  return (
    <div className="flex items-center justify-center lg:h-[400px] text-[var(--line-strong)]" aria-hidden>
      <ArrowRight className="hidden lg:block" size={30} strokeWidth={2.75} />
      <ArrowDown className="lg:hidden" size={30} strokeWidth={2.75} />
    </div>
  );
}

export default function Landing() {
  const home = shot("ios-home.png");
  const pathShot = shot("ios-path.png");
  const lesson = shot("ios-lesson.png");
  const bookPage = shot("book-page.png");
  const bookSlide = shot("book-slide.png");
  return (
    <div className="overflow-x-hidden">
      <header className="mx-auto flex h-[72px] w-full max-w-[1120px] items-center justify-between px-4 sm:px-6">
        <Logo />
        <nav className="flex items-center gap-2 sm:gap-3">
          <a href="#ios" className="hidden rounded-[12px] px-3 py-2 font-bold text-muted hover:text-ink sm:block">
            iPhone app
          </a>
          <Link href="/app" className="btn btn-sm">
            Start studying
          </Link>
        </nav>
      </header>

      <main>
        <section className="mx-auto w-full max-w-[1120px] px-4 pt-8 sm:px-6 sm:pt-14">
          <div className="mx-auto max-w-[760px] text-center">
            <h1 className="display text-[40px] min-[400px]:text-[44px] lg:text-[48px]">Anything you want to learn, turned into lessons, a book and slides.</h1>
            <p className="mx-auto mt-5 max-w-[600px] text-[18px] leading-relaxed text-muted sm:text-[19px]">
              Drop in book screenshots, class slides, PDFs, or a photo of the whiteboard. OpenStudy sorts it, builds the lessons, and plans your study days until it sticks.
            </p>
            <div className="mx-auto mt-8 grid max-w-[460px] grid-cols-1 gap-3 min-[420px]:grid-cols-2">
              <Link href="/app" className="btn btn-block">
                Start studying
              </Link>
              <a href="#ios" className="btn btn-secondary btn-block">
                <Smartphone size={20} strokeWidth={2.5} /> iPhone app
              </a>
            </div>
          </div>

          <div className="mt-12 rounded-[32px] bg-shelf px-4 py-8 sm:mt-16 sm:px-10 sm:py-12">
            <div className="mx-auto flex max-w-[940px] flex-col items-center gap-10 lg:flex-row lg:items-center lg:justify-center lg:gap-14">
              <div className="w-full max-w-[520px]">
                <p className="kicker mb-3 text-center lg:text-left">Try it. This is a live lesson from the samples.</p>
                <HeroDemo />
              </div>
              <div className="flex flex-col items-center">
                <IPhoneFrame src={home} alt="OpenStudy home screen on iPhone" width={264} />
                <p className="mt-4 text-[14px] font-bold text-muted">OpenStudy on iPhone</p>
              </div>
            </div>
          </div>
        </section>

        <section className="mx-auto w-full max-w-[1120px] px-4 pt-20 sm:px-6 sm:pt-28">
          <h2 className="text-center text-[30px] font-black leading-tight tracking-tight sm:text-[36px]">From whatever you saved to a study plan</h2>
          <p className="mx-auto mt-3 max-w-[580px] text-center text-muted">
            A book page, a lecture slide, a photo of the whiteboard. Each lands on its project, becomes lessons, and fits into your days.
          </p>
          <div className="mt-12 grid items-start gap-6 lg:grid-cols-[1fr_auto_1fr_auto_1fr] lg:gap-4">
            <figure>
              <div className="flex items-center justify-center py-2 lg:h-[400px] lg:py-0">
                <SourcesStack bookText="You can make more friends in two months by becoming interested in other people than you can in two years by trying to get other people interested in you. Smile. Remember that a person's name is to that person the sweetest sound." />
              </div>
              <figcaption className="mt-4 text-center font-extrabold">What you saved</figcaption>
            </figure>
            <Arrow />
            <figure>
              <div className="flex items-center justify-center py-2 lg:h-[400px] lg:py-0">
                <ShelfVisual />
              </div>
              <figcaption className="mt-4 text-center font-extrabold">Sorted into projects</figcaption>
            </figure>
            <Arrow />
            <figure>
              <div className="flex items-center justify-center py-2 lg:h-[400px] lg:py-0">
                <PlanVisual />
              </div>
              <figcaption className="mt-4 text-center font-extrabold">Planned into your days</figcaption>
            </figure>
          </div>
        </section>

        {/* Spec 45: real screens of a sample set, read as a book and played as slides. The words come first in
            the page, so a screen reader meets the heading before the pictures; wide screens show the pictures left. */}
        {bookPage && bookSlide && (
          <section className="mx-auto w-full max-w-[1120px] px-4 pt-20 sm:px-6 sm:pt-28" data-testid="landing-book">
            <div className="mx-auto grid max-w-[980px] items-center gap-10 lg:grid-cols-[560px_1fr]">
              <div className="lg:order-2">
                <h2 className="text-[30px] font-black leading-tight tracking-tight sm:text-[36px]">Review a whole set in one sitting</h2>
                <p className="mt-3 max-w-[420px] text-[18px] leading-relaxed text-muted">
                  The ideas and terms in a set can also be read as a short book, made from your own pages. Print it as a PDF, or play it as slides before the exam.
                </p>
              </div>
              {/* The book page sits over the slide's bottom corner, below its sentence. */}
              <div className="relative pb-[30%] pl-[18%] lg:order-1">
                {/* eslint-disable-next-line @next/next/no-img-element */}
                <img
                  src={bookSlide}
                  alt="A slide from a study set: Criticism is futile because it puts a person on the defensive."
                  width={2000}
                  height={1250}
                  loading="lazy"
                  className="block w-full rounded-[20px] border-2 border-line bg-paper"
                />
                {/* eslint-disable-next-line @next/next/no-img-element */}
                <img
                  src={bookPage}
                  alt="The same set as a book: Chapter 1, Handling People, with its key ideas."
                  width={840}
                  height={1040}
                  loading="lazy"
                  className="absolute bottom-0 left-0 block w-[40%] rounded-[16px] border-2 border-line bg-paper shadow-[0_12px_32px_rgba(20,20,15,0.12)]"
                />
              </div>
            </div>
          </section>
        )}

        <section className="mx-auto w-full max-w-[1120px] px-4 pt-20 sm:px-6 sm:pt-28">
          <div className="mx-auto grid max-w-[980px] items-center gap-10 lg:grid-cols-[1fr_520px]">
            <div>
              <h2 className="text-[30px] font-black leading-tight tracking-tight sm:text-[36px]">Quotes, word for word</h2>
              <p className="mt-3 max-w-[420px] text-[18px] leading-relaxed text-muted">
                For books, some lines are worth knowing exactly. Say yes to a Quotes lesson and you fill in, reorder, then type them from memory.
              </p>
            </div>
            <QuotesDemo />
          </div>
        </section>

        <section id="ios" className="mx-auto w-full max-w-[1120px] scroll-mt-6 px-4 pt-20 sm:px-6 sm:pt-28">
          <div className="rounded-[32px] border-2 border-line px-5 py-10 sm:px-10 sm:py-12">
            <div className="grid items-center gap-10 lg:grid-cols-[1fr_auto]">
              <div className="max-w-[520px]">
                <h2 className="text-[30px] font-black leading-tight tracking-tight sm:text-[36px]">OpenStudy for iPhone</h2>
                <p className="mt-3 text-[18px] leading-relaxed text-muted">
                  Coming soon to the App Store. One account works on both, so a subscription on the web carries over to your iPhone.
                </p>
                <ul className="mt-5 grid grid-cols-1 gap-3 text-[17px]">
                  <li className="flex gap-3">
                    <span className="mt-2 h-2 w-2 flex-none rounded-full bg-blue" />
                    <span>Finds the notes already in your Photos: book screenshots, whiteboards, handwritten pages.</span>
                  </li>
                  <li className="flex gap-3">
                    <span className="mt-2 h-2 w-2 flex-none rounded-full bg-blue" />
                    <span>Brings in your Apple Notes with a one-tap Shortcut.</span>
                  </li>
                  <li className="flex gap-3">
                    <span className="mt-2 h-2 w-2 flex-none rounded-full bg-blue" />
                    <span>Reads your pages right on the iPhone, with no upload needed.</span>
                  </li>
                </ul>
              </div>
              <div className="flex justify-center gap-4">
                <IPhoneFrame src={pathShot} alt="Lesson path on iPhone" width={210} />
                <div className="hidden sm:block">
                  <IPhoneFrame src={lesson} alt="A lesson on iPhone" width={210} />
                </div>
              </div>
            </div>
          </div>
        </section>

        <section className="mx-auto w-full max-w-[1120px] px-4 py-24 text-center sm:px-6 sm:py-32">
          <h2 className="mx-auto max-w-[640px] text-[32px] font-black leading-tight tracking-tight sm:text-[40px]">Start with what you already saved.</h2>
          <p className="mx-auto mt-3 max-w-[520px] text-muted">
            {/* Read at build time: Plus is for sale only with accounts configured and OPENSTUDY_PAYMENTS=1 (spec 24). */}
            {paymentsEnabled()
              ? "Importing and sorting your notes is free, and so is studying what your AI assistants save. Lessons and your study plan come with OpenStudy Plus: 7 days free, then $10 a month."
              : "Importing, sorting and studying your notes is free."}
          </p>
          <Link href="/app" className="btn mt-8 min-w-[220px]">
            Start studying
          </Link>
        </section>
      </main>

      <footer className="border-t-2 border-line">
        <div className="mx-auto flex w-full max-w-[1120px] flex-col items-center justify-between gap-3 px-4 py-8 text-[14px] font-bold text-muted sm:flex-row sm:px-6">
          <Logo />
          <p>Made for the things you actually want to learn.</p>
          <nav className="flex gap-4">
            <Link href="/terms" className="hover:text-ink">
              Terms
            </Link>
            <Link href="/privacy" className="hover:text-ink">
              Privacy
            </Link>
          </nav>
        </div>
      </footer>
    </div>
  );
}
