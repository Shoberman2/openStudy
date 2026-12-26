"use client";

// A study set as a book (spec 45): its topics as chapters, read top to bottom, saved as a PDF from print.
import Link from "next/link";
import { useParams } from "next/navigation";
import { useEffect, useMemo, useRef } from "react";
import { currentLesson, openTopics, logEvent, projectLessons } from "@/engine/library";
import { studyBook, type BookQuestion, type BookFigure } from "@/engine/studybook";
import { useLibrary } from "@/lib/store";
import { BackHeader, Loading, Page } from "@/components/app/AppChrome";
import { useImageUrl } from "@/components/app/SourceImage";
import { Paragraphs } from "@/components/exercise/Written";

const LETTERS = "ABCD";

export default function BookPage() {
  const { id } = useParams<{ id: string }>();
  const { lib, ready, update } = useLibrary();
  const book = useMemo(() => (ready ? studyBook(lib, id) : null), [ready, lib, id]);
  const logged = useRef(false);

  useEffect(() => {
    if (!book || logged.current) return;
    logged.current = true;
    update((l) => logEvent(l, "book_opened", { lessons: book.chapters.length }));
  }, [book, update]);

  // A printed book shows every answer: the answers open before printing, and close again after it,
  // except the ones the reader had opened.
  useEffect(() => {
    let opened = new Set<HTMLDetailsElement>();
    const answers = () => [...document.querySelectorAll<HTMLDetailsElement>("details[data-answer]")];
    const before = () => {
      opened = new Set(answers().filter((d) => d.open));
      answers().forEach((d) => (d.open = true));
    };
    const after = () => answers().forEach((d) => (d.open = opened.has(d)));
    window.addEventListener("beforeprint", before);
    window.addEventListener("afterprint", after);
    return () => {
      window.removeEventListener("beforeprint", before);
      window.removeEventListener("afterprint", after);
    };
  }, []);

  if (!ready) return <Loading />;
  const back = `/app/p/${id}`;
  if (!book)
    return (
      <>
        <BackHeader href={lib.projects.some((p) => p.id === id) ? back : "/app"} title="Book" />
        <Page>
          <p className="py-10 text-center text-[17px] text-muted">There is nothing to read yet. Once this set has a topic with cards, it can be read as a book.</p>
        </Page>
      </>
    );

  const next = currentLesson(openTopics(lib, projectLessons(lib, id)));
  const savePdf = () => {
    update((l) => logEvent(l, "book_printed", { lessons: book.chapters.length }));
    window.print();
  };
  const backMatter = [book.quiz.length ? "the final quiz" : "", book.glossary.length ? "the glossary" : "", book.quotes.length ? "lines worth knowing" : ""].filter(Boolean);

  return (
    <>
      <div className="print:hidden">
        <BackHeader
          href={back}
          right={
            <button className="rounded-full px-3 py-2 text-[16px] font-bold text-muted hover:bg-shelf hover:text-ink" onClick={savePdf}>
              Save as PDF
            </button>
          }
        />
      </div>
      <Page>
        {/* A long term (a DNA sequence, a URL) wraps instead of widening the page. */}
        <article className="book pb-6 text-[18px] leading-relaxed [overflow-wrap:anywhere]" data-testid="study-book">
          <header className="pb-12 pt-6 text-center">
            <h1 className="text-[40px] font-black leading-[1.05] tracking-tight">{book.title}</h1>
            {book.author && <p className="mt-3 text-[18px] font-bold text-muted">{book.type === "book" ? `by ${book.author}` : book.author}</p>}
            <p className="mt-2 text-[16px] text-muted">
              Made from your {book.pages} page{book.pages === 1 ? "" : "s"} in OpenStudy
            </p>
          </header>

          <section aria-labelledby="how-to-read">
            <h2 id="how-to-read" className="text-[24px] font-black leading-tight">
              How to Read This Book
            </h2>
            <p className="mt-2">
              {book.chapters.every((ch) => ch.written?.teach)
                ? "Each chapter is one idea from your pages: what it says, a line to remember it by and a few questions to check yourself."
                : "Each chapter is one topic from your pages. It opens with its key ideas, then the rest of what your pages say, the terms to know and a few questions to check yourself."}
              {backMatter.length ? ` At the back: ${listOf(backMatter)}.` : ""}
            </p>
          </section>

          <nav aria-labelledby="contents" className="mt-10">
            <h2 id="contents" className="text-[24px] font-black leading-tight">
              Contents
            </h2>
            <ol className="mt-3 space-y-2">
              {book.chapters.map((ch) => (
                <li key={ch.lessonId}>
                  <a href={`#chapter-${ch.n}`} className="font-bold text-blue hover:underline">
                    Chapter {ch.n}: {ch.title}
                  </a>
                </li>
              ))}
              {book.quiz.length > 0 && <BackLink href="#final-quiz" label="Final Quiz" />}
              {book.glossary.length > 0 && <BackLink href="#glossary" label="Glossary" />}
              {book.quotes.length > 0 && <BackLink href="#lines" label="Lines Worth Knowing" />}
            </ol>
          </nav>

          {book.chapters.map((ch) => (
            <section key={ch.lessonId} id={`chapter-${ch.n}`} aria-labelledby={`chapter-${ch.n}-title`} className="mt-16 scroll-mt-20 print:break-before-page">
              <h2 id={`chapter-${ch.n}-title`} className="text-[30px] font-black leading-tight tracking-tight">
                Chapter {ch.n}: {ch.title}
              </h2>
              {ch.summary && <p className={`mt-3 text-[20px] leading-snug ${ch.written?.teach ? "font-extrabold" : "font-semibold text-muted"}`}>{ch.summary}</p>}

              {/* A theme written from the pages (spec 54.6): its explanation, then a line from the page. */}
              {ch.written?.teach && <Paragraphs text={ch.written.teach} className="mt-5" />}
              {ch.written?.quote && (
                <figure className="mt-7 break-inside-avoid">
                  <blockquote className="serif text-[22px] leading-snug">“{ch.written.quote.text}”</blockquote>
                  {ch.written.quote.page && <figcaption className="mt-1.5 text-[16px] font-bold text-muted">Page {ch.written.quote.page}</figcaption>}
                </figure>
              )}

              {(ch.keyIdeas.length > 0 || !!ch.written?.points.length) && (
                <>
                  <h3 className="mt-8 text-[20px] font-black">Key Ideas</h3>
                  <ul className="mt-3 list-disc space-y-3 pl-6 marker:text-blue">
                    {ch.keyIdeas.map((idea, i) => (
                      <li key={i} className="font-bold leading-snug">
                        {idea}
                      </li>
                    ))}
                    {ch.written?.points.map((p, i) => (
                      <li key={`w${i}`} className="leading-snug">
                        <span className="font-extrabold">{lead(p.about)}</span> {p.text}
                      </li>
                    ))}
                  </ul>
                </>
              )}

              {ch.more.length > 0 && (
                <>
                  <h3 className="mt-8 text-[20px] font-black">More From Your Pages</h3>
                  {ch.more.map((para, i) => (
                    <p key={i} className="mt-3">
                      {para.join(" ")}
                    </p>
                  ))}
                </>
              )}

              {ch.figures.map((f) => (
                <Figure key={f.cardId} figure={f} />
              ))}

              {ch.terms.length > 0 && (
                <>
                  <h3 className="mt-8 text-[20px] font-black">Terms to Know</h3>
                  <dl className="mt-3 space-y-3">
                    {ch.terms.map((t, i) => (
                      <div key={i}>
                        <dt className={`font-black ${t.code ? "code" : ""}`}>{t.term}</dt>
                        <dd className="text-muted">{t.definition}</dd>
                      </div>
                    ))}
                  </dl>
                </>
              )}

              {ch.check.length > 0 && (
                <>
                  <h3 className="mt-8 text-[20px] font-black">Check Yourself</h3>
                  <Questions questions={ch.check} />
                </>
              )}

              {ch.canYou.length > 0 && (
                <>
                  <h3 className="mt-8 text-[20px] font-black">Before You Move On</h3>
                  <ul className="mt-3 list-disc space-y-2 pl-6">
                    {ch.canYou.map((line) => (
                      <li key={line}>{line}</li>
                    ))}
                  </ul>
                </>
              )}

              <Link href={`/app/learn/${ch.lessonId}`} className="btn btn-secondary btn-block mt-8 print:hidden">
                Practice this chapter
              </Link>
            </section>
          ))}

          {book.quiz.length > 0 && (
            <section id="final-quiz" aria-labelledby="final-quiz-title" className="mt-16 scroll-mt-20 print:break-before-page">
              <h2 id="final-quiz-title" className="text-[30px] font-black leading-tight tracking-tight">
                Final Quiz
              </h2>
              <p className="mt-2 text-muted">
                {new Set(book.quiz.map((q) => q.chapter)).size === book.chapters.length ? "A question from every chapter. " : ""}Answer each one before you open it.
              </p>
              <Questions questions={book.quiz} showChapter />
            </section>
          )}

          {book.glossary.length > 0 && (
            <section id="glossary" aria-labelledby="glossary-title" className="mt-16 scroll-mt-20 print:break-before-page">
              <h2 id="glossary-title" className="text-[30px] font-black leading-tight tracking-tight">
                Glossary
              </h2>
              <dl className="mt-4 space-y-3">
                {book.glossary.map((t) => (
                  <div key={t.term}>
                    <dt className={`font-black ${t.code ? "code" : ""}`}>{t.term}</dt>
                    <dd className="text-muted">
                      {t.definition} <span className="whitespace-nowrap text-[16px]">(Chapter {t.chapter})</span>
                    </dd>
                  </div>
                ))}
              </dl>
            </section>
          )}

          {book.quotes.length > 0 && (
            <section id="lines" aria-labelledby="lines-title" className="mt-16 scroll-mt-20 print:break-before-page">
              <h2 id="lines-title" className="text-[30px] font-black leading-tight tracking-tight">
                Lines Worth Knowing
              </h2>
              <ul className="mt-4 space-y-6">
                {book.quotes.map((q, i) => (
                  <li key={i}>
                    <blockquote className="serif text-[22px] leading-snug">{q.text}</blockquote>
                    {q.by && <p className="mt-1 text-[16px] font-bold text-muted">{q.by}</p>}
                  </li>
                ))}
              </ul>
            </section>
          )}

          {next && (
            <section className="mt-16 rounded-[20px] bg-shelf p-6 text-center print:hidden">
              <h2 className="text-[24px] font-black leading-tight">Make It Stick</h2>
              <p className="mt-2 text-[17px] text-muted">Reading is the start. A few minutes of practice a day keeps it.</p>
              {/* A long topic title wraps onto a second line instead of widening the page. */}
              <Link href={`/app/learn/${next.id}`} className="btn btn-block mt-5 !h-auto min-h-[52px] !whitespace-normal !py-3 text-center leading-snug">
                {next.sessions === 0 ? `Start ${next.title}` : `Continue ${next.title}`}
              </Link>
            </section>
          )}
        </article>
      </Page>
    </>
  );
}

/** What a point is about, led into its text: a question already ends in a mark of its own. */
const lead = (about: string) => (/[?.!]$/.test(about) ? about : `${about}:`);

const listOf = (xs: string[]) => (xs.length <= 1 ? xs.join("") : `${xs.slice(0, -1).join(", ")} and ${xs[xs.length - 1]}`);

function BackLink({ href, label }: { href: string; label: string }) {
  return (
    <li>
      <a href={href} className="font-bold text-blue hover:underline">
        {label}
      </a>
    </li>
  );
}

function Questions({ questions, showChapter }: { questions: BookQuestion[]; showChapter?: boolean }) {
  return (
    <ol className="mt-3 space-y-6">
      {questions.map((q, i) => (
        <li key={q.id} className="break-inside-avoid">
          <p className="font-bold leading-snug">
            {i + 1}. {q.prompt}
            {showChapter && <span className="font-semibold text-muted"> (Chapter {q.chapter})</span>}
          </p>
          {q.choices.length > 0 && (
            <ul className="mt-2 space-y-1 pl-5">
              {q.choices.map((c, ci) => (
                <li key={c}>
                  {LETTERS[ci]}. {c}
                </li>
              ))}
            </ul>
          )}
          <details data-answer className="mt-2">
            <summary className="inline-flex min-h-11 cursor-pointer items-center font-extrabold text-blue print:hidden">Show answer</summary>
            <p className="font-semibold text-green">
              Answer: {q.choices.length ? `${LETTERS[q.choices.indexOf(q.answer)]}. ` : ""}
              {q.answer}
            </p>
          </details>
        </li>
      ))}
    </ol>
  );
}

function Figure({ figure }: { figure: BookFigure }) {
  const url = useImageUrl(figure.image);
  if (!url) return null;
  return (
    <figure className="mt-8 break-inside-avoid">
      {/* On paper a tall picture fits one page with its caption. */}
      {/* eslint-disable-next-line @next/next/no-img-element */}
      <img
        src={url}
        alt={figure.caption || "A page from your notes"}
        className="w-full rounded-[16px] border-2 border-line object-contain print:mx-auto print:max-h-[200mm] print:w-auto print:max-w-full"
      />
      {figure.caption && <figcaption className="mt-2 text-[16px] font-bold text-muted">{figure.caption}</figcaption>}
    </figure>
  );
}
