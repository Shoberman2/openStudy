// End-to-end check of the core study flow in a real browser (spec 6, 8 and 16), against a running
// server: onboarding, import a notes file, sort, create the project, open it, play a lesson to the
// end, then confirm the progress shows on Home and that typed code is graded.
//
// Usage: npm run build && npx next start -p 3100   (in another terminal)
//        npm run e2e                                (or E2E_URL=https://<preview> npm run e2e)
//        Protected preview: E2E_VERCEL_AUTH=1 E2E_URL=https://<preview> node --env-file=.env.local scripts/e2e-core.mjs
// Uses playwright-core with the Chromium that Playwright installed (npx playwright install chromium).
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { chromium } from "playwright-core";

const BASE = (process.env.E2E_URL ?? "http://localhost:3100").replace(/\/$/, "");
const HEADLESS = process.env.E2E_HEADED !== "1";

const R_NOTES = `# R Basics

The assignment operator in R is <-, for example x <- 5 stores 5 in x.
c() combines values into a vector, for example c(1, 2, 3).
A data frame is a table where each column is a vector of the same length.
str(df) shows the structure of a data frame, including column types.
head(df) returns the first six rows of a data frame.
summary(df) gives the minimum, quartiles, mean and maximum of each numeric column.
The $ operator selects one column of a data frame, for example df$age.
R indexes vectors starting at 1, not 0.

# The Tidyverse

install.packages("dplyr") downloads a package from CRAN once.
library(dplyr) loads an installed package into the current session.
filter() keeps the rows of a data frame that match a condition.
select() keeps only the columns you name.
mutate() adds new columns or changes existing ones.
The pipe operator %>% passes the result on its left into the function on its right.
`;

const results = [];
const check = (name, ok, detail = "") => {
  results.push({ name, ok });
  console.log(`${ok ? "PASS" : "FAIL"}  ${name}${detail ? `  (${detail})` : ""}`);
};

const browser = await chromium.launch({ headless: HEADLESS });
const WIDTH = Number(process.env.E2E_WIDTH ?? 1280);
const ctx = await browser.newContext({ viewport: { width: WIDTH, height: WIDTH < 600 ? 844 : 900 } });
// Protected Vercel previews: E2E_VERCEL_AUTH=1 with VERCEL_OIDC_TOKEN (vercel env pull) sends the
// short-lived token, only to the preview's own origin, as Vercel's Trusted Sources header.
if (process.env.E2E_VERCEL_AUTH === "1" && process.env.VERCEL_OIDC_TOKEN) {
  const token = process.env.VERCEL_OIDC_TOKEN;
  await ctx.route(`${BASE}/**`, (route) => route.continue({ headers: { ...route.request().headers(), "x-vercel-trusted-oidc-idp-token": token } }));
}
const page = await ctx.newPage();
const errors = [];
page.on("console", (m) => m.type() === "error" && errors.push(m.text()));
page.on("pageerror", (e) => errors.push(`pageerror: ${e.message}`));

// E2E_SHOTS=<dir> saves a screenshot of each key screen, for the design check at 390 and 1440 px.
const shot = async (name, pg = page) => {
  if (!process.env.E2E_SHOTS) return;
  await pg.waitForTimeout(250);
  await pg.screenshot({ path: `${process.env.E2E_SHOTS}/${WIDTH}-${name}.png`, fullPage: true });
};
const click = (name) => page.getByRole("button", { name, exact: true }).click();
const textOf = async () => (await page.locator("body").innerText()).replace(/\s+/g, " ");

// All reads/writes use the isolated Playwright browser context created above.
// The stored project (title, category), read from IndexedDB: the category is no longer shown (17.2).
const storedProject = (projectId) => page.evaluate(async (projectId) => {
  const db = await new Promise((resolve, reject) => {
    const req = indexedDB.open("openstudy");
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
  try {
    return await new Promise((resolve, reject) => {
      const req = db.transaction("library", "readonly").objectStore("library").get("library-v1");
      req.onsuccess = () => resolve(req.result.projects.find((p) => p.id === projectId));
      req.onerror = () => reject(req.error);
    });
  } finally {
    db.close();
  }
}, projectId);

const fixture = (projectId, makeReady = false) => page.evaluate(async ({ projectId, makeReady }) => {
  const db = await new Promise((resolve, reject) => {
    const req = indexedDB.open("openstudy");
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
  try {
    return await new Promise((resolve, reject) => {
      const tx = db.transaction("library", makeReady ? "readwrite" : "readonly");
      const store = tx.objectStore("library");
      let lessonIds;
      tx.oncomplete = () => resolve(lessonIds);
      tx.onerror = () => reject(tx.error);
      const req = store.get("library-v1");
      req.onsuccess = () => {
        const lib = req.result;
        const lessons = lib.lessons.filter((l) => l.projectId === projectId).sort((a, b) => a.order - b.order);
        lessonIds = lessons.map((l) => l.id);
        if (!makeReady) return;
        for (const l of lessons.slice(0, 2)) l.level = 3;
        const c = lib.cards.find((card) => card.projectId === projectId);
        c.srs = { ...c.srs, state: "review", due: new Date(0).toISOString() };
        store.put(lib, "library-v1");
      };
    });
  } finally {
    db.close();
  }
}, { projectId, makeReady });

// E2E_ONLY=triage, kindle, folders or proof runs just that journey, for its screenshots at each width and theme.
if (process.env.E2E_ONLY === "triage" || process.env.E2E_ONLY === "kindle" || process.env.E2E_ONLY === "folders" || process.env.E2E_ONLY === "proof") {
  try {
    if (process.env.E2E_ONLY === "triage") await triageJourney();
    else if (process.env.E2E_ONLY === "kindle") await kindleJourney();
    else if (process.env.E2E_ONLY === "folders") await folderJourney();
    else await proofJourney();
  } catch (e) {
    check(`${process.env.E2E_ONLY} journey finished without an exception`, false, String(e).split("\n")[0]);
  }
  await browser.close();
  const failedOnly = results.filter((r) => !r.ok).length;
  console.log(`\n${results.length - failedOnly} passed, ${failedOnly} failed`);
  process.exit(failedOnly ? 1 : 0);
}

try {
  // 1. Landing.
  const t0 = Date.now();
  await page.goto(`${BASE}/`);
  await page.getByText("Anything you want to learn, turned into lessons, a book and slides.").waitFor();
  check("landing renders", true, `${Date.now() - t0} ms`);
  {
    // The book and slides section (spec 45) is there, showing the slide and the book page, and both screens load.
    const section = page.getByTestId("landing-book");
    const shown = (await section.count()) === 1;
    if (shown) await section.scrollIntoViewIfNeeded();
    const loaded = shown
      ? await section.evaluate((el) =>
          Promise.all(
            [...el.querySelectorAll("img")].map((img) => {
              img.loading = "eager";
              const ok = () => `${new URL(img.currentSrc || img.src).pathname}:${img.naturalWidth > 0}`;
              return img.decode().then(ok, ok);
            }),
          ),
        )
      : [];
    const want = ["/book-page.png:true", "/book-slide.png:true"];
    check("landing shows the book and slides with both screens loaded (spec 45)", JSON.stringify([...loaded].sort()) === JSON.stringify(want), JSON.stringify(loaded));
  }

  // 2. Onboarding (spec 6.2 / 8.6).
  await page.goto(`${BASE}/app`);
  await page.waitForURL(/\/app\/welcome/);
  // Three screens (spec 17.2): what you study, minutes a day, add notes.
  await shot("welcome");
  await page.getByRole("button", { name: /^Classes/ }).click();
  await click("Continue");
  await page.getByRole("button", { name: /^10 minutes a day/ }).click();
  await click("Continue");
  await page.getByRole("button", { name: /^Upload files/ }).click();
  await page.waitForURL(/\/app\/import/);
  check("onboarding", true);

  // 3. Import a notes file (spec 8.2).
  await page.locator('[data-testid="file-input"]').setInputFiles({ name: "r-basics.md", mimeType: "text/markdown", buffer: Buffer.from(R_NOTES) });
  await page.getByText(/Added \d+ pages? from 1 file/).first().waitFor({ timeout: 20_000 });
  check("import notes file", true);

  // 4. Sort and create (spec 3.3 / 9.6). Accounts off or comped: no paywall in the way.
  await page.getByRole("link", { name: "Sort pages" }).click();
  await page.waitForURL(/\/app\/sort/);
  await page.getByRole("button", { name: /^Create (study set|all)/ }).first().waitFor();
  const shortlist = page.getByTestId("shortlist");
  await shortlist.waitFor({ timeout: 10_000 }).catch(() => {});
  const ideas = await shortlist.locator("li").count();
  check("sort shows Worth Practicing First from the notes", ideas >= 2 && (await shortlist.getByRole("button", { name: "Start this drill" }).isVisible()), `${ideas} ideas`);
  await shot("sort");
  const fields = await page.locator("input").evaluateAll((els) => els.map((e) => e.value));
  check("sort uses the file name for the project title", fields.includes("R-basics"), fields.filter(Boolean).join(", "));
  await page.getByRole("button", { name: /^Create (study set|all)/ }).first().click();
  await page.waitForURL((u) => /\/app(\/p\/[^/]+|\/learn\/[^/]+)?$/.test(u.pathname), { timeout: 20_000 });
  const paywalled = (await textOf()).includes("Start free trial");
  check("project created without a dead-end paywall", !paywalled);
  check("creating a study set opens its first drill", /\/app\/learn\//.test(new URL(page.url()).pathname));

  // 5. Project screen: answer the focus sheet, open the first lesson.
  await page.goto(`${BASE}/app`);
  await page.locator('a[href^="/app/p/"]').first().waitFor();
  const projectHref = await page.locator('a[href^="/app/p/"]').first().getAttribute("href");
  const projectId = projectHref.split("/").pop();
  check("R notes are filed under Computer Science", (await storedProject(projectId))?.category === "Computer Science");
  await page.goto(`${BASE}${projectHref}`);
  await page.getByText(/Opens when 2 topics reach level 3/).waitFor();
  await page.goto(`${BASE}${projectHref.replace("/app/p/", "/app/test/")}`);
  const back = page.getByRole("link", { name: "Back to project" });
  const locked = page.getByText("Reach level 3 in 2 topics to take your practice test.");
  await locked.or(page.getByRole("button", { name: "Next", exact: true })).first().waitFor();
  const directTestLocked = await locked.isVisible() && await back.isVisible();
  check("direct practice test link respects the project lock", directTestLocked);
  if (directTestLocked) await back.click();
  else await page.goto(`${BASE}${projectHref}`);
  await page.locator('ul[aria-label="Topics"] button').first().waitFor();
  await page.waitForTimeout(500);
  await shot("focus-sheet");
  const everything = page.getByRole("button", { name: "Everything", exact: true });
  if (await everything.isVisible().catch(() => false)) await everything.click();
  const [, secondLessonId] = await fixture(projectId);
  await page.goto(`${BASE}/app/learn/${secondLessonId}`);
  // No locks (spec 17): any topic opens straight into a drill.
  await page.getByRole("button", { name: "Check", exact: true }).waitFor({ timeout: 20_000 });
  check("any topic opens directly, no locks", await page.getByRole("progressbar", { name: "Lesson progress" }).isVisible());
  await page.goto(`${BASE}${projectHref}`);
  await page.locator('ul[aria-label="Topics"] button').first().click();
  const sheetStart = page.getByRole("dialog").locator('a[href^="/app/learn/"]');
  await sheetStart.first().waitFor();
  const learnHref = await sheetStart.first().getAttribute("href");
  check("a topic row opens its lesson", !!learnHref);

  // 6. Play the lesson to the end. Unknown questions get a guess; the feedback panel shows the
  //    right answer, which is remembered for when the question comes back (mistakes re-queue).
  await page.goto(`${BASE}${learnHref}`);
  await page.getByRole("button", { name: "Check", exact: true }).waitFor({ timeout: 20_000 });
  await shot("lesson");
  const memory = new Map();
  let syntaxPrompts = 0;
  let typedCode = false;
  let done = false;
  for (let step = 0; step < 120 && !done; step++) {
    const body = await textOf();
    if (/ done /.test(body) && /Accuracy/.test(body) && /Time/.test(body) && !(await page.locator('[role="status"]').count())) {
      done = true;
      break;
    }
    const key = body.split(/ 1 /)[0].slice(0, 160);
    if (/Pick what it does|Which code|Write the code/.test(body)) syntaxPrompts++;
    if (/Write the code/.test(body)) typedCode = true;
    const known = memory.get(key);
    if (/^.{0,40}Match the pairs/.test(body)) {
      const tiles = await page.locator("button.tile").all();
      const half = tiles.length / 2;
      for (let i = 0; i < half; i++) {
        for (let j = half; j < tiles.length; j++) {
          if (!(await tiles[i].isEnabled()) || !(await tiles[j].isEnabled())) continue;
          await tiles[i].click();
          await tiles[j].click();
          await page.waitForTimeout(450);
          if (!(await tiles[i].isEnabled())) break;
        }
      }
    } else if (await page.getByRole("button", { name: "Compare with the source" }).isVisible().catch(() => false)) {
      await page.getByLabel("Your explanation").fill("I would use this when I write R code to clean and look at a data set for class.");
      await click("Compare with the source");
      await click("Got it");
    } else if (await page.getByLabel("Your answer").isVisible().catch(() => false)) {
      await page.getByLabel("Your answer").fill(known ?? "x");
      await click("Check");
    } else if (await page.locator("button.chip:not(.is-used)").first().isVisible().catch(() => false)) {
      const chips = await page.locator("button.chip:not(.is-used)").all();
      let picked = false;
      for (const c of chips) {
        if (known && (await c.innerText()).trim() === known) {
          await c.click();
          picked = true;
        }
      }
      if (!picked) await chips[0].click();
      const checkBtn = page.getByRole("button", { name: "Check", exact: true });
      if (await checkBtn.isEnabled()) await checkBtn.click();
      else continue;
    } else {
      const tiles = await page.locator("button.tile").all();
      let picked = false;
      for (const t of tiles) {
        const label = (await t.innerText()).replace(/^\d\s*/, "").trim();
        if (known && label === known) {
          await t.click();
          picked = true;
        }
      }
      if (!picked && tiles[0]) await tiles[0].click();
      await click("Check");
    }
    const status = page.locator('[role="status"]');
    await status.waitFor({ timeout: 5000 }).catch(() => undefined);
    const s = (await status.innerText().catch(() => "")).replace(/\s+/g, " ");
    const m = s.match(/Correct answer:\s*(.+?)(?:\s*From .*|\s*Continue.*)?$/);
    if (m) memory.set(key, m[1].trim());
    await page.getByRole("button", { name: "Continue", exact: true }).click();
  }
  check("lesson plays to the end", done);
  check("the first drill asks for an exam date", await page.getByText(/^Got an exam for /).isVisible());
  check(
    "the end screen shows XP from memory and day 1 of the streak (spec 27)",
    (await page.getByText("From memory").isVisible()) && /\d+ XP/.test(await textOf()) && (await page.getByText("Come back tomorrow for day 2.").isVisible()),
  );
  check(
    "the end screen celebrates the topic's new level with a ring (spec 28)",
    (await page.getByTestId("celebration").isVisible()) && (await page.getByText("Level 1 of 5. Finish it again to reach level 2.").isVisible()),
  );
  // Let the ring finish filling before the picture.
  if (process.env.E2E_SHOTS) await page.waitForTimeout(1200);
  await shot("complete");
  if (process.env.E2E_SHOTS) {
    await page.evaluate(() => document.documentElement.setAttribute("data-theme", "dark"));
    await shot("complete-dark");
    await page.evaluate(() => document.documentElement.removeAttribute("data-theme"));
  }
  check("syntax questions asked about the code", syntaxPrompts > 0, `${syntaxPrompts} seen`);
  check("first session asks for typed code", typedCode);
  await click("Continue");

  // 7. Progress shows: today's lesson is checked off on Home, the streak counts it in Profile.
  await page.goto(`${BASE}/app`);
  await page.getByRole("heading", { name: "Today" }).waitFor();
  check("Home checks off today's lesson", (await page.getByLabel("Done").count()) > 0);
  check("Home shows the kind streak (spec 27)", await page.getByText("1-day streak.").isVisible());
  await shot("home");
  await page.goto(`${BASE}${projectHref}`);
  await page.locator('ul[aria-label="Topics"] button').first().waitFor();
  {
    const rows = await page.locator('ul[aria-label="Topics"] > li').count();
    const rings = await page.locator('ul[aria-label="Topics"] > li > button svg circle').count();
    const begun = await page.locator('ul[aria-label="Topics"] button[aria-label$="level 1 of 5"] .lucide-check').count();
    check("the set page shows the path: a ring per topic, a check on the one begun (spec 28)", rows > 0 && rings >= 2 * rows && begun === 1, `${rows} rows, ${rings} circles, ${begun} checked`);
  }
  await shot("project");
  await page.goto(`${BASE}/app`);
  check("Home shows no XP counter", !/\d+ XP/.test(await textOf()));
  await page.goto(`${BASE}/app/profile`);
  await page.getByText("Streak").first().waitFor();
  check("streak counts the session in Profile", /Streak\s*1 day/.test(await textOf()));
  if (process.env.E2E_SHOTS) {
    await page.goto(`${BASE}/app/settings`);
    await page.getByRole("radio", { name: "Dark" }).click();
    await shot("settings-dark");
    await page.goto(`${BASE}/app`);
    await page.getByRole("heading", { name: "Today" }).waitFor();
    await shot("home-dark");
    await page.goto(`${BASE}${projectHref}`);
    await page.locator('ul[aria-label="Topics"] button').first().waitFor();
    await shot("project-dark");
    await page.goto(`${BASE}/`);
    await page.getByText("Anything you want to learn").first().waitFor();
    check("landing stays light after choosing dark", (await page.evaluate(() => document.documentElement.dataset.theme)) !== "dark");
    await page.goto(`${BASE}/app/settings`);
    await page.getByRole("radio", { name: "Light" }).click();
  }

  // 8. Put the isolated browser fixture at the eligibility threshold and make one review due.
  await fixture(projectId, true);
  await page.evaluate(() => localStorage.setItem("os-debug", "1"));
  await page.goto(`${BASE}/app/plan`);
  const today = page.getByTestId("plan-day").first();
  await today.getByRole("heading", { name: "Today" }).waitFor();
  const review = today.getByRole("link", { name: /Review 1 card/ });
  await review.waitFor();
  check("today's plan links to due practice", (await review.getAttribute("href")) === "/app/practice");
  await review.click();
  await page.getByRole("button", { name: "Check", exact: true }).waitFor();
  check("practice opens a due review", true);
  await page.goto(`${BASE}${projectHref}`);
  // After the first drill the focus question appears once (17.2); answer it like a person would.
  const focusSheet = page.getByRole("dialog", { name: "Choose a focus" });
  await focusSheet.waitFor({ timeout: 3000 }).catch(() => undefined);
  if (await focusSheet.isVisible()) {
    check("focus is asked after the first drill", true);
    await focusSheet.getByRole("button", { name: "Everything", exact: true }).click();
  }
  if (process.env.E2E_SHOTS) {
    // The path with the focus question answered.
    await focusSheet.waitFor({ state: "hidden" }).catch(() => undefined);
    await shot("path");
    await page.evaluate(() => document.documentElement.setAttribute("data-theme", "dark"));
    await shot("path-dark");
    await page.evaluate(() => document.documentElement.removeAttribute("data-theme"));
  }
  // The set as a book and as slides (spec 45), with the focus question answered.
  await focusSheet.waitFor({ state: "hidden" }).catch(() => undefined);
  await page.getByTestId("open-book").click();
  await page.getByTestId("study-book").waitFor();
  {
    const book = await textOf();
    check("the set reads as a book: contents, a chapter, its key ideas (spec 45)", /Contents/.test(book) && /Chapter 1: /.test(book) && /Key Ideas|Terms to Know/.test(book));
  }
  await shot("book");
  await page.goto(`${BASE}${projectHref}/slides`);
  await page.getByTestId("slideshow").waitFor();
  {
    const first = await page.getByText(/^1 of \d+$/).innerText();
    await page.keyboard.press("ArrowRight");
    const second = await page.getByText(/^2 of \d+$/).count();
    check("the set plays as slides, moved with the arrow keys (spec 45)", /^1 of \d+$/.test(first) && second === 1, first);
  }
  await shot("slides");
  await page.goto(`${BASE}${projectHref}`);
  await page.getByTestId("practice-test").click();
  await page.getByRole("progressbar", { name: "Test progress" }).waitFor();
  check("practice test opens at two ready lessons", true);

  // Complete the test with one deliberate miss and open the focused review.
  const advance = page.getByRole("button", { name: /^(Next|Finish test)$/ });
  let previous;
  for (let i = 0; i < 20; i++) {
    await page.waitForFunction((last) => window.__osEx && window.__osEx.id !== last, previous);
    const ex = await page.evaluate(() => window.__osEx);
    previous = ex.id;
    if (ex.type === "type" || ex.type === "term-type") {
      await page.getByLabel("Your answer").fill(i === 0 ? "not-a-correct-answer" : ex.answer);
    } else if (ex.type === "tf") {
      await page.getByRole("button", { name: (ex.truth !== (i === 0)) ? /True/ : /False/ }).click();
    } else {
      const answer = i === 0 ? ex.options.find((o) => o !== ex.answer) ?? ex.answer : ex.answer;
      await page.locator("button.tile").getByText(answer, { exact: true }).first().click();
    }
    const last = await advance.innerText() === "Finish test";
    await advance.click();
    if (last) break;
  }
  await page.getByRole("heading", { name: "Practice test done" }).waitFor();
  check("practice test scores each lesson", await page.getByRole("region", { name: "Accuracy by lesson" }).locator("li").count() === 2);
  await click("Review your misses");
  await page.getByRole("button", { name: "Check", exact: true }).waitFor();
  check("practice test opens review of misses", true);

  // 8b. Worth Practicing First (spec 18): one tap from a new pile into a drill on the top idea.
  await page.goto(`${BASE}/app/import`);
  const PY = "# Python Lists\n\nlen(xs) returns the number of items in a list.\nxs.append(4) adds an item to the end of a list.\nsorted(xs) returns a new sorted list and leaves the original unchanged.\nlen(xs) is also how you check whether a list is empty.\n";
  await page.locator('[data-testid="file-input"]').setInputFiles({ name: "python-lists.md", mimeType: "text/markdown", buffer: Buffer.from(PY) });
  await page.getByText(/Added \d+ pages? from 1 file/).first().waitFor({ timeout: 20_000 });
  await page.getByRole("link", { name: "Sort pages" }).click();
  await page.getByRole("button", { name: "Start this drill" }).click({ timeout: 15_000 });
  await page.waitForURL(/\/app\/learn\//, { timeout: 20_000 });
  await page.getByRole("button", { name: "Check", exact: true }).waitFor({ timeout: 15_000 });
  check("Start this drill opens a drill on the new pile", true);

  // 8c. Remember a Fact (spec 19): save a lookup, see it listed, prefill from a Shortcut link.
  await page.goto(`${BASE}/app`);
  await page.getByRole("link", { name: "Remember a fact" }).click();
  await page.waitForURL(/\/app\/remember/);
  await page.getByLabel("What did you look up?").fill("How far away is the Moon?");
  await page.getByLabel("The answer").fill("About 238,900 miles");
  await page.getByRole("button", { name: "Remember" }).click();
  await page.getByText("Saved. First quiz tomorrow.").waitFor();
  const listed = await page.getByRole("region", { name: "Looked Up" }).getByText("About 238,900 miles").isVisible();
  let stored = false;
  for (let i = 0; i < 20 && !stored; i++) {
    stored = !!(await storedProject("lookedup"));
    if (!stored) await page.waitForTimeout(100);
  }
  check("Remember a fact saves it to Looked Up", listed && stored);
  await shot("remember");
  await page.goto(`${BASE}/app/remember?q=${encodeURIComponent("Speed of light?")}&a=${encodeURIComponent("About 186,000 miles per second")}`);
  check("a Shortcut link fills in the fact", (await page.getByLabel("The answer").inputValue()) === "About 186,000 miles per second");
  await page.goto(`${BASE}/app`);
  const lookedRow = page.getByRole("link", { name: /Looked Up\s*1 fact/ });
  await lookedRow.waitFor({ timeout: 10_000 }).catch(() => {});
  check("Home lists Looked Up with its fact count", await lookedRow.isVisible());

  // 8d. Save from Apple Books (spec 20): the link the Shortcut opens, then a real paste.
  const BOOKS_LINK = "“Eliminate all other factors, and the one which remains must be the truth.”\n\nExcerpt From\nThe Sign of the Four\nArthur Conan Doyle\nhttps://books.apple.com/us/book/the-sign-of-the-four/id395537209\nThis material may be protected by copyright.";
  const BOOKS_PASTE = "“Binary search only works when the list is sorted.”\n\nExcerpt From\nGrokking Algorithms\nAditya Bhargava\nThis material may be protected by copyright.";
  await page.goto(`${BASE}/app/import`);
  await page.getByRole("link", { name: "Save from Apple Books" }).click();
  await page.waitForURL(/\/app\/excerpt/);
  await page.goto(`${BASE}/app/excerpt#t=${encodeURIComponent(BOOKS_LINK)}`);
  const excerptResult = page.getByTestId("excerpt-result");
  await excerptResult.getByText("Saved to your inbox").waitFor({ timeout: 10_000 });
  check(
    "a Shortcut link saves a Books excerpt with its title and author",
    (await excerptResult.getByText("The Sign of the Four").isVisible()) && (await excerptResult.getByText("Arthur Conan Doyle").isVisible()) && !page.url().includes("#t="),
  );
  await shot("excerpt-saved");
  await page.goto(`${BASE}/app/excerpt#t=${encodeURIComponent(BOOKS_LINK)}`);
  await excerptResult.getByText("Already in your inbox.").waitFor({ timeout: 10_000 });
  check("opening the same link twice saves it once", true);
  await ctx.grantPermissions(["clipboard-read", "clipboard-write"], { origin: BASE }).catch(() => {});
  await page.evaluate((t) => navigator.clipboard.writeText(t), BOOKS_PASTE);
  await page.getByLabel("Excerpt").focus();
  await page.keyboard.press("ControlOrMeta+V");
  await excerptResult.getByText("Grokking Algorithms").waitFor({ timeout: 10_000 });
  check("pasting a Books excerpt saves it at once", true);
  await page.goto(`${BASE}/app/sort`);
  await page.getByRole("button", { name: /^Create (study set|all)/ }).first().waitFor({ timeout: 15_000 });
  const sortTitles = await page.locator("input").evaluateAll((els) => els.map((e) => e.value));
  check("Sort groups excerpts by their book", sortTitles.includes("The Sign of the Four") && sortTitles.includes("Grokking Algorithms"), sortTitles.filter(Boolean).join(", "));
  {
    // Looked Up (spec 19) holds saved facts only: no Sort group offers it as a set to file pages into, and a
    // set's Pages tab never offers it as a place to move a page.
    const pickers = await page.getByLabel("Add to an existing study set").evaluateAll((els) => els.map((s) => [...s.options].map((o) => o.value).filter(Boolean)));
    check(
      "Sort does not offer Looked Up as a set for imported pages (spec 19)",
      pickers.length > 0 && pickers.every((ids) => ids.length > 0 && !ids.includes("lookedup")),
      `${pickers.length} pickers, ${JSON.stringify(pickers[0] ?? [])}`,
    );
    await page.goto(`${BASE}/app`);
    await page.locator('a[href^="/app/p/"]', { hasText: "R-basics" }).first().click();
    await page.waitForURL(/\/app\/p\//);
    await page.getByRole("tab", { name: "Pages" }).click();
    await page.getByRole("button", { name: "Move", exact: true }).first().click();
    const sheet = page.getByRole("dialog", { name: "Move page" });
    await sheet.getByText("Move to another study set").waitFor();
    const moveTo = await sheet.locator("button.tile").allInnerTexts();
    check("a page cannot be moved into Looked Up (spec 19)", moveTo.length > 0 && !moveTo.some((t) => /Looked Up/.test(t)), moveTo.join(" | "));
    await page.keyboard.press("Escape");
    await sheet.waitFor({ state: "hidden" });
  }

  // 8e. Bulk import that holds up (spec 21), in its own browser profile: 300 files, leaving the screen
  // mid-import, a stale second tab writing meanwhile, the same files again, a reload mid-import,
  // blocked network, and real OCR on a screenshot and a scanned PDF.
  await bulkImport();

  // 8f. Pilot log (spec 23), in its own browser profile: join by link, import, shortlist, drill,
  // download. The download holds counts and opaque ids only, and nothing is uploaded.
  await pilotJourney();

  // 8g. Triage (spec 23), in its own browser profile: Star, Skip and Undo on the shortlist, Save for
  // later, File suggested sets with a starter bite, Inbox clear, Restore, and Find more ideas.
  await triageJourney();

  // 8h. Kindle highlights and R files (spec 25), in its own browser profile.
  await kindleJourney();

  // 8h2. Whole folders (spec 47), in its own browser profile.
  await folderJourney();

  // 8h3. Practice with nothing due (spec 54), in its own browser profile: the quiz opens when an answer comes in.
  await lateAnswerJourney();

  // 8i. Proof of recall (spec 26), in its own browser profile with a controlled clock: a lesson, then
  // reviews when due across more than a week, typed from memory, until the evidence says Remembered.
  await proofJourney();

  // 9. Pages that must always load.
  for (const p of ["/app/excerpt", "/app/remember", "/app/plan", "/app/practice", "/app/profile", "/app/settings", "/app/import", "/privacy", "/terms"]) {
    const r = await page.goto(`${BASE}${p}`);
    check(`GET ${p}`, !!r && r.ok());
  }
  await page.goto(`${BASE}/api/health`);
  const health = JSON.parse(await page.locator("body").innerText());
  check("/api/health answers", typeof health.ai === "boolean", JSON.stringify(health));

  const real = errors.filter((e) => !/favicon/i.test(e));
  check("no console errors", real.length === 0, real.slice(0, 3).join(" | "));
} catch (e) {
  check("flow finished without an exception", false, String(e).split("\n")[0]);
  // Leave evidence for the failing step: a screenshot and the page text, outside the repo.
  const stamp = Date.now();
  await page.screenshot({ path: `/tmp/openstudy-e2e-fail-${stamp}.png` }).catch(() => undefined);
  const text = await page.locator("body").innerText().catch(() => "");
  console.log(`  at ${page.url()}\n  screen: /tmp/openstudy-e2e-fail-${stamp}.png\n  text: ${text.replace(/\s+/g, " ").slice(0, 400)}`);
} finally {
  await browser.close();
}

async function bulkImport() {
  const bctx = await browser.newContext({ viewport: { width: WIDTH, height: WIDTH < 600 ? 844 : 900 } });
  if (process.env.E2E_VERCEL_AUTH === "1" && process.env.VERCEL_OIDC_TOKEN) {
    const token = process.env.VERCEL_OIDC_TOKEN;
    await bctx.route(`${BASE}/**`, (route) => route.continue({ headers: { ...route.request().headers(), "x-vercel-trusted-oidc-idp-token": token } }));
  }
  const watch = (p) => {
    p.on("console", (m) => m.type() === "error" && errors.push(m.text()));
    p.on("pageerror", (e) => errors.push(`pageerror: ${e.message}`));
    return p;
  };
  const a = watch(await bctx.newPage());
  const stored = (p) =>
    p.evaluate(async () => {
      const db = await new Promise((resolve, reject) => {
        const req = indexedDB.open("openstudy");
        req.onsuccess = () => resolve(req.result);
        req.onerror = () => reject(req.error);
      });
      try {
        return await new Promise((resolve, reject) => {
          const req = db.transaction("library", "readonly").objectStore("library").get("library-v1");
          req.onsuccess = () => {
            const lib = req.result ?? { pages: [], projects: [], cards: [] };
            resolve({ bulk: lib.pages.filter((x) => /^bulk-/.test(x.sourceName ?? "")).length, pages: lib.pages.length, facts: lib.cards.filter((c) => c.projectId === "lookedup").length });
          };
          req.onerror = () => reject(req.error);
        });
      } finally {
        db.close();
      }
    });
  const files = (from, to) =>
    Array.from({ length: to - from }, (_, k) => {
      const i = from + k;
      return { name: `bulk-${i}.txt`, mimeType: "text/plain", buffer: Buffer.from(`Note ${i}: idea ${i} explains why a sorted list of ${i} items needs about ${Math.ceil(Math.log2(i + 2))} binary search steps.`) };
    });
  const summary = (p) => p.getByTestId("import-summary").innerText({ timeout: 180_000 });

  try {
    // Onboard, which lands on Add notes.
    await a.goto(`${BASE}/app`);
    await a.waitForURL(/\/app\/welcome/);
    await a.getByRole("button", { name: /^Classes/ }).click();
    await a.getByRole("button", { name: "Continue", exact: true }).click();
    await a.getByRole("button", { name: /^10 minutes a day/ }).click();
    await a.getByRole("button", { name: "Continue", exact: true }).click();
    await a.getByRole("button", { name: /^Upload files/ }).click();
    await a.waitForURL(/\/app\/import/);

    // A second tab opened before the import, which writes while the import runs.
    const b = watch(await bctx.newPage());
    await b.goto(`${BASE}/app/remember`);
    await b.getByLabel("What did you look up?").waitFor();

    let peak = 0;
    const sampler = setInterval(() => {
      a.locator('[data-status="reading"]').count().then((n) => (peak = Math.max(peak, n)), () => undefined);
    }, 50);
    const t0 = Date.now();
    // Paused part way (this page runs slower until then), so the other tab's save lands in the middle
    // of this import: 300 small files can otherwise finish in under a second.
    const cdp = await a.context().newCDPSession(a);
    await cdp.send("Emulation.setCPUThrottlingRate", { rate: 4 });
    await a.locator('[data-testid="file-input"]').setInputFiles(files(0, 300));
    await a.getByText(/^Reading \d+ of 300$/).waitFor({ timeout: 10_000 });
    await a.getByRole("button", { name: "Pause import" }).click();
    await cdp.send("Emulation.setCPUThrottlingRate", { rate: 1 });

    // Leave for Home mid-import: the import is kept and Home says so.
    await a.getByRole("link", { name: "Back" }).click();
    await a.waitForURL((u) => new URL(u).pathname === "/app");
    const line = a.getByTestId("import-status-line");
    await line.waitFor({ timeout: 10_000 });
    const lineText = await line.innerText();
    check("an import in progress shows on Home with a status line", /Import paused at \d+ of 300/.test(lineText), lineText.split("\n")[0]);

    await b.getByLabel("What did you look up?").fill("How many bones are in the human body?");
    await b.getByLabel("The answer").fill("206");
    await b.getByRole("button", { name: "Remember" }).click();
    await b.getByText("Saved. First quiz tomorrow.").waitFor();

    await line.getByRole("link", { name: "View" }).click();
    await a.waitForURL(/\/app\/import/);
    await a.getByRole("button", { name: "Resume import" }).click();
    const first = await summary(a);
    clearInterval(sampler);
    // The other tab's save is journaled at once and folded into the stored library just after.
    let s1 = await stored(a);
    const w0 = Date.now();
    while (s1.facts < 1 && Date.now() - w0 < 5_000) {
      await a.waitForTimeout(50);
      s1 = await stored(a);
    }
    check("300 files import with every page saved", /^Added 300 pages from 300 files\./.test(first) && s1.bulk === 300, `${first} · ${s1.bulk} stored · ${Date.now() - t0} ms`);
    check("no more than two files are read at once", peak > 0 && peak <= 2, `peak ${peak}`);
    check("a stale second tab's write does not drop imported pages", s1.facts === 1 && s1.bulk === 300, JSON.stringify(s1));

    // The same 300 files again: skipped by their bytes, nothing added.
    const t1 = Date.now();
    await a.locator('[data-testid="file-input"]').setInputFiles(files(0, 300));
    await a.getByText(/^Reading \d+ of 300$/).waitFor({ timeout: 10_000 });
    const again = await summary(a);
    const s2 = await stored(a);
    await a.getByRole("button", { name: "Show all 300 files" }).click();
    const skippedRows = await a.locator('[data-status="duplicate"]').count();
    check("choosing the same files again adds nothing", /^Added 0 pages from 300 files\./.test(again) && s2.bulk === 300 && skippedRows === 300, `${again} · ${skippedRows} rows read Already added · ${Date.now() - t1} ms`);

    // A reload mid-import: what was saved stays, the screen says so, and choosing the files again finishes the rest.
    // This page runs 20 times slower here, so the reload lands while files are still being read (40
    // small files otherwise finish between two looks at the screen).
    await cdp.send("Emulation.setCPUThrottlingRate", { rate: 20 });
    await a.locator('[data-testid="file-input"]').setInputFiles(files(300, 340));
    await a.getByText(/^Reading ([5-9]|[1-3]\d) of 40$/).waitFor({ timeout: 30_000 });
    await a.reload();
    await cdp.send("Emulation.setCPUThrottlingRate", { rate: 1 });
    await a.getByTestId("import-interrupted").waitFor({ timeout: 10_000 });
    check("a reload mid-import says it stopped", /Import stopped before it finished/.test(await a.getByTestId("import-interrupted").innerText()));
    const mid = (await stored(a)).bulk;
    await a.locator('[data-testid="file-input"]').setInputFiles(files(300, 340));
    const after = await summary(a);
    const s3 = await stored(a);
    check("choosing them again finishes without duplicates", s3.bulk === 340 && mid > 300 && mid < 340, `${mid - 300} saved before the reload · ${after}`);

    // A phone-shaped book screenshot, and the same picture as a scanned (image-only) PDF.
    const maker = await bctx.newPage();
    await maker.setViewportSize({ width: 390, height: 844 });
    await maker.setContent(`<body style="margin:0;font:19px/1.6 Georgia,serif;color:#111;background:#fff;padding:70px 28px">
      <p style="text-align:center;font:14px system-ui;color:#666">Grokking Algorithms</p>
      <p>Binary search is an algorithm that takes a sorted list of elements as input. If the element you are looking for is in that list, binary search returns the position where it is located.</p>
      <p>With binary search, you guess the middle number and eliminate half the remaining numbers every time. For a list of one hundred numbers, it takes at most seven steps.</p>
      <p style="text-align:center;font:14px system-ui;color:#666">32 of 256</p></body>`);
    const png = await maker.screenshot({ scale: "device" });
    await maker.setContent(`<body style="margin:0"><img src="data:image/png;base64,${png.toString("base64")}" style="width:100%"></body>`);
    await maker.emulateMedia({ media: "screen" });
    const scanned = await maker.pdf({ width: "390px", height: "844px", printBackground: true });
    await maker.close();

    // Text files still import with the server and CDNs unreachable; a picture, which needs the text
    // reader from the CDN, says so instead of staying on Reading.
    await bctx.route(/\/api\/|cdn\.jsdelivr\.net|tessdata|unpkg\.com/, (r) => r.abort());
    const errorsBefore = errors.length;
    const t2 = Date.now();
    await a.locator('[data-testid="file-input"]').setInputFiles([...files(340, 345), { name: "offline-shot.png", mimeType: "image/png", buffer: png }]);
    const offline = await summary(a);
    check("files import with the network blocked", /^Added 5 pages from 6 files\./.test(offline), offline);
    const shotRow = a.locator('[data-testid="import-item"]', { hasText: "offline-shot.png" });
    const shotText = await shotRow.innerText();
    check("a picture with no text reader fails fast with a clear message", (await shotRow.getAttribute("data-status")) === "error" && /Could not load the text reader/.test(shotText) && Date.now() - t2 < 60_000, `${Date.now() - t2} ms · ${shotText.replace(/\s+/g, " ")}`);
    await bctx.unroute(/\/api\/|cdn\.jsdelivr\.net|tessdata|unpkg\.com/);
    // The browser reports the blocked reader script itself; that one is expected here.
    for (let i = errors.length - 1; i >= errorsBefore; i--) if (/importScripts.*cdn\.jsdelivr\.net/.test(errors[i])) errors.splice(i, 1);

    // Real OCR: the screenshot, then the scanned PDF.
    await a.locator('[data-testid="file-input"]').setInputFiles({ name: "IMG_0001.png", mimeType: "image/png", buffer: png });
    const shotSummary = await summary(a);
    check("a book screenshot is read with OCR and saved", /^Added 1 page from 1 file\./.test(shotSummary), shotSummary);
    await a.locator('[data-testid="file-input"]').setInputFiles({ name: "IMG_0001.png", mimeType: "image/png", buffer: png });
    await a.getByText("Already added").waitFor({ timeout: 30_000 });
    check("the same screenshot again is skipped", true);
    await a.locator('[data-testid="file-input"]').setInputFiles({ name: "scanned-chapter.pdf", mimeType: "application/pdf", buffer: scanned });
    const pdfSummary = await summary(a);
    const pdfRow = await a.locator('[data-testid="import-item"]').first().innerText();
    check("a scanned PDF page is read with OCR", /scanned pages? read/.test(pdfRow) || /already in your library/i.test(pdfRow), `${pdfSummary} · ${pdfRow.replace(/\s+/g, " ")}`);
    await b.close();
  } finally {
    await bctx.close();
  }
}

async function triageJourney() {
  // E2E_SCHEME=dark checks the triage screens with dark mode chosen in Settings (kept on the device).
  const scheme = process.env.E2E_SCHEME === "dark" ? "dark" : "light";
  const tctx = await browser.newContext({ viewport: { width: WIDTH, height: WIDTH < 600 ? 844 : 900 } });
  if (scheme === "dark") await tctx.addInitScript(() => localStorage.setItem("openstudy.theme", "dark"));
  if (process.env.E2E_VERCEL_AUTH === "1" && process.env.VERCEL_OIDC_TOKEN) {
    const token = process.env.VERCEL_OIDC_TOKEN;
    await tctx.route(`${BASE}/**`, (route) => route.continue({ headers: { ...route.request().headers(), "x-vercel-trusted-oidc-idp-token": token } }));
  }
  const p = await tctx.newPage();
  p.on("console", (m) => m.type() === "error" && errors.push(m.text()));
  p.on("pageerror", (e) => errors.push(`pageerror: ${e.message}`));
  const pText = async () => (await p.locator("body").innerText()).replace(/\s+/g, " ");
  const topics = [
    ["Binary search", "Binary search checks the middle item of a sorted list and halves the range each step."],
    ["Merge sort", "Merge sort splits a list in half, sorts each half, and merges the sorted halves."],
    ["Quicksort", "Quicksort picks a pivot and partitions the list into smaller and larger items."],
    ["Selection sort", "Selection sort finds the smallest remaining item and moves it to the front on each pass."],
    ["Insertion sort", "Insertion sort builds a sorted prefix by inserting each new item into its place."],
    ["Hash tables", "A hash table maps keys to buckets with a hash function for constant time lookups."],
    ["Breadth-first search", "Breadth-first search explores a graph level by level using a queue."],
    ["Depth-first search", "Depth-first search follows one path as deep as it can go using a stack."],
    ["Dijkstra", "Dijkstra's algorithm finds shortest paths in graphs with nonnegative edge weights."],
    ["Big O notation", "Big O notation describes how running time grows as the input size grows."],
    ["Recursion", "Recursion solves a problem by calling the same function on a smaller input until a base case."],
    ["Stacks", "A stack is a last in, first out structure with push and pop operations."],
    ["Queues", "A queue is a first in, first out structure with enqueue and dequeue operations."],
    ["Linked lists", "A linked list stores items in nodes where each node points to the next node."],
    ["Greedy algorithms", "A greedy algorithm picks the locally best choice at each step and never looks back."],
    ["Dynamic programming", "Dynamic programming solves overlapping subproblems once and stores their answers in a table."],
  ];
  const course = topics.map(([t, line]) => `# ${t}\n\n${line}\n${t} appears on the algorithms midterm outline.`).join("\n\n");
  try {
    await p.goto(`${BASE}/app`);
    await p.waitForURL(/\/app\/welcome/);
    await p.getByRole("button", { name: /^Classes/ }).click();
    await p.getByRole("button", { name: "Continue", exact: true }).click();
    await p.getByRole("button", { name: /^10 minutes a day/ }).click();
    await p.getByRole("button", { name: "Continue", exact: true }).click();
    await p.getByRole("button", { name: /^Upload files/ }).click();
    await p.waitForURL(/\/app\/import/);
    await p.locator('[data-testid="file-input"]').setInputFiles([
      { name: "algorithms-course.md", mimeType: "text/markdown", buffer: Buffer.from(course) },
      { name: "r-basics.md", mimeType: "text/markdown", buffer: Buffer.from(R_NOTES) },
    ]);
    await p.getByText(/Added \d+ pages? from 2 files/).first().waitFor({ timeout: 30_000 });
    await p.getByRole("tab", { name: "Paste text" }).click();
    await p.getByLabel("Pasted notes").fill("Pick up the dry cleaning and call the dentist about Friday.");
    await p.getByRole("button", { name: /^Add 1 excerpt/ }).click();
    await p.goto(`${BASE}/app/sort`);
    const triage = p.getByTestId("triage");
    await triage.waitFor({ timeout: 20_000 });
    const tri = (await triage.innerText()).replace(/\s+/g, " ");
    check("triage separates sets named by their source from ones that need a look", /2 study sets named by their source/.test(tri) && /1 needs a look/.test(tri), tri.slice(0, 160));
    await shot(`triage-${scheme}`, p);

    // Star, Skip and Undo.
    const list = p.getByTestId("shortlist");
    await list.waitFor({ timeout: 15_000 });
    const titles = async () => (await list.getByTestId("shortlist-idea").allInnerTexts()).map((t) => t.split("\n")[0].trim());
    const before = await titles();
    await list.getByRole("button", { name: `Skip ${before[0]}`, exact: true }).click();
    await p.getByText(`Skipped ${before[0]}.`).waitFor();
    const skipped = await titles();
    check("Skip takes an idea off the shortlist and the next one fills in", !skipped.includes(before[0]) && skipped.length === before.length, skipped.join(" | "));
    await p.getByRole("button", { name: "Undo", exact: true }).click();
    await p.waitForFunction((t) => document.querySelector('[data-testid="shortlist"]')?.textContent?.includes(t), before[0]);
    check("Undo brings the skipped idea back", (await titles()).includes(before[0]));
    const last = before[before.length - 1];
    await list.getByRole("button", { name: `Star ${last}`, exact: true }).click();
    await list.getByRole("button", { name: `Starred: ${last}`, exact: true }).waitFor();
    check("a starred idea moves to the top", (await titles())[0] === last, (await titles()).join(" | "));
    await list.getByRole("button", { name: "View source" }).first().click();
    const sheet = p.getByRole("dialog", { name: "Source page" });
    await sheet.waitFor();
    check("View source opens the page the idea came from", (await sheet.innerText()).length > 40);
    await p.keyboard.press("Escape");
    await sheet.waitFor({ state: "hidden" });

    // Save the uncertain set for later, then file the sure ones.
    await triage.getByRole("button", { name: "Save it for later" }).click();
    await p.getByTestId("saved-for-later").waitFor();
    check("Save for later moves the set out of the inbox", !(await triage.innerText()).includes("needs a look"));
    await triage.getByRole("button", { name: "File 2 suggested sets" }).click();
    const clear = p.getByTestId("inbox-clear");
    await clear.waitFor({ timeout: 60_000 });
    const clearText = (await clear.innerText()).replace(/\s+/g, " ");
    check("filing both sets leaves the inbox clear with the saved page waiting", /Filed 18 pages into 2 study sets/.test(clearText) && /1 page saved for later/.test(clearText), clearText);
    await shot(`inbox-clear-${scheme}`, p);
    await p.goto(`${BASE}/app`);
    await p.locator('a[href^="/app/p/"]').first().waitFor();
    check("Home does not count saved pages as pages to sort", !/to sort/.test(await pText()));
    await p.goto(`${BASE}/app/sort`);
    await clear.waitFor({ timeout: 20_000 });
    check("Inbox clear survives a reload", true);
    await clear.getByRole("button", { name: "Restore to inbox" }).click();
    await p.getByTestId("sort-group").first().waitFor({ timeout: 20_000 });
    check("Restore to inbox brings the saved page back to sort", (await p.getByTestId("sort-group").count()) === 1 && /1 needs a look/.test(await p.getByTestId("triage").innerText()));

    // Find more ideas on the big set.
    await p.goto(`${BASE}/app`);
    const setLink = p.locator('a[href^="/app/p/"]').filter({ hasText: /lgorithms/ }).first();
    await setLink.waitFor();
    await setLink.click();
    const more = p.getByTestId("more-ideas");
    await more.waitFor({ timeout: 15_000 });
    const moreText = (await more.innerText()).replace(/\s+/g, " ");
    const topicButtons = p.locator('ul[aria-label="Topics"] > li > button');
    const topicsBefore = await topicButtons.count();
    check("a big set starts with 12 pages and keeps the rest for later", /^4 pages not in a topic yet/.test(moreText) && topicsBefore > 0, `${moreText.slice(0, 40)}; ${topicsBefore} topics`);
    await shot(`more-ideas-${scheme}`, p);
    await more.getByRole("button", { name: "Find more ideas" }).click();
    await more.waitFor({ state: "detached", timeout: 30_000 });
    const topicsAfter = await topicButtons.count();
    check("Find more ideas builds topics from the waiting pages", topicsAfter > topicsBefore, `${topicsBefore} -> ${topicsAfter}`);

    // A set whose first 12 pages are too thin for a topic still opens with one: its starter bite grows.
    const notes =
      "Photosynthesis turns light energy into chemical energy stored in glucose. It takes place in the chloroplasts of plant cells. " +
      "Chlorophyll absorbs red and blue light and reflects green light. The light reactions split water and release oxygen as a by-product. " +
      "The Calvin cycle uses carbon dioxide, ATP and NADPH to build sugars. Plants grow faster when light, water and carbon dioxide are plentiful.";
    const thin = [...Array.from({ length: 12 }, (_, i) => `# Unit ${i + 1}\n\nRead unit ${i + 1}.`), `# Unit 13\n\n${notes}`].join("\n\n");
    await p.goto(`${BASE}/app/import`);
    await p.locator('[data-testid="file-input"]').setInputFiles({ name: "plant-biology.md", mimeType: "text/markdown", buffer: Buffer.from(thin) });
    await p.getByText(/Added 13 pages from 1 file/).first().waitFor({ timeout: 30_000 });
    await p.goto(`${BASE}/app/sort`);
    const plants = p.getByTestId("sort-group").filter({ hasText: /lant/ }).first();
    await plants.waitFor({ timeout: 20_000 });
    await plants.getByRole("button", { name: "Create study set", exact: true }).click();
    await p.waitForURL(/\/app\/(learn|p)\//, { timeout: 30_000 });
    check("a set whose first 12 pages are thin still opens with a topic", /\/app\/learn\//.test(p.url()), p.url().replace(BASE, ""));
  } finally {
    await tctx.close();
  }
}

async function folderJourney() {
  // A folder of book folders: each book folder becomes its own study set, named after it, with every
  // readable file inside (sub-folders too); hidden and unreadable files are left out.
  const root = mkdtempSync(join(tmpdir(), "openstudy-folders-"));
  const put = (rel, text) => {
    mkdirSync(join(root, rel, ".."), { recursive: true });
    writeFileSync(join(root, rel), text);
  };
  put("Books/Atomic Habits/01 habits.md", "# Habits\n\nHabits are the compound interest of self-improvement. Small changes add up over years.\n");
  put("Books/Atomic Habits/Part 2/02 systems.md", "# Systems\n\nYou do not rise to the level of your goals. You fall to the level of your systems.\n");
  put("Books/Deep Work/deep work.md", "# Deep work\n\nDeep work is professional activity performed in a state of distraction-free concentration.\n");
  // A folder whose name starts like another's stays its own set (the review's "Biology" and "Biology Lab").
  put("Books/Deep Work Notes/my notes.md", "# Rituals\n\nSchedule every minute of the day and batch shallow work into one block.\n");
  put("Books/.DS_Store", "junk");
  put("Books/Deep Work/cover.xyz", "not a note");
  const fctx = await browser.newContext({ viewport: { width: WIDTH, height: WIDTH < 600 ? 844 : 900 } });
  if (process.env.E2E_VERCEL_AUTH === "1" && process.env.VERCEL_OIDC_TOKEN) {
    const token = process.env.VERCEL_OIDC_TOKEN;
    await fctx.route(`${BASE}/**`, (route) => route.continue({ headers: { ...route.request().headers(), "x-vercel-trusted-oidc-idp-token": token } }));
  }
  const f = await fctx.newPage();
  f.on("console", (m) => m.type() === "error" && errors.push(m.text()));
  f.on("pageerror", (e) => errors.push(`pageerror: ${e.message}`));
  try {
    await f.goto(`${BASE}/app`);
    await f.waitForURL(/\/app\/welcome/);
    await f.getByRole("button", { name: /^Classes/ }).click();
    await f.getByRole("button", { name: "Continue", exact: true }).click();
    await f.getByRole("button", { name: /^10 minutes a day/ }).click();
    await f.getByRole("button", { name: "Continue", exact: true }).click();
    await f.getByRole("button", { name: /^Upload files/ }).click();
    await f.waitForURL(/\/app\/import/);
    const chooseFolder = f.getByRole("button", { name: "Choose a folder", exact: true });
    await chooseFolder.waitFor({ timeout: 10_000 }).catch(() => {});
    check("Import offers Choose a folder", await chooseFolder.isVisible());
    await shot("import-folders", f);
    // The drop zone's own button opens the file picker; Choose a folder opens the folder picker.
    const [filesChooser] = await Promise.all([f.waitForEvent("filechooser"), f.getByRole("button", { name: "Choose files", exact: true }).click()]);
    const [folderChooser] = await Promise.all([f.waitForEvent("filechooser"), chooseFolder.click()]);
    check(
      "Choose files opens the file picker and Choose a folder the folder picker",
      (await filesChooser.element().getAttribute("data-testid")) === "file-input" && (await folderChooser.element().getAttribute("data-testid")) === "folder-input",
    );
    await folderChooser.setFiles(join(root, "Books"));
    await f.getByText(/Added \d+ pages? from 4 files/).first().waitFor({ timeout: 20_000 });
    check(
      "a folder's hidden and unreadable files are left out, and a screen reader hears it",
      (await f.getByRole("status").filter({ hasText: "Left out 1 file that is not notes, slides, documents or pictures." }).count()) === 1,
    );
    await f.goto(`${BASE}/app/sort`);
    await f.getByRole("button", { name: /^Create (study set|all)/ }).first().waitFor({ timeout: 15_000 });
    const sizes = await f.locator('[data-testid="sort-group"]').evaluateAll((els) => Object.fromEntries(els.map((s) => [s.querySelector("input")?.value ?? "", s.querySelectorAll("li").length])));
    check(
      "each book folder becomes one study set named after it, sub-folders included, similar names kept apart",
      Object.keys(sizes).sort().join("|") === "Atomic Habits|Deep Work|Deep Work Notes" && sizes["Atomic Habits"] >= 2 && sizes["Deep Work"] >= 1 && sizes["Deep Work Notes"] >= 1,
      JSON.stringify(sizes),
    );
    // Filing them all at once keeps them apart too: "Deep Work Notes" never joins the "Deep Work" just made.
    await f.getByRole("button", { name: /^Create all \d+ study sets$/ }).click();
    await f.waitForURL(new RegExp(`${BASE.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}/app/?$`), { timeout: 60_000 });
    // Home lists each set as a link: its name, then "N topics".
    const setsAfter = async () =>
      f.getByRole("link").evaluateAll((els) => els.map((e) => /^(.+?)\d+ topics?\b/.exec(e.textContent?.trim() ?? "")?.[1]).filter(Boolean));
    await f.getByText("Deep Work Notes").first().waitFor({ timeout: 15_000 }).catch(() => {});
    const made = await setsAfter();
    check("Create all makes one study set per folder", ["Atomic Habits", "Deep Work", "Deep Work Notes"].every((t) => made.includes(t)) && made.length === 3, JSON.stringify(made));
  } catch (e) {
    check("folder journey finished", false, String(e).split("\n")[0]);
  } finally {
    await fctx.close();
    rmSync(root, { recursive: true, force: true });
  }
}

async function kindleJourney() {
  const kctx = await browser.newContext({ viewport: { width: WIDTH, height: WIDTH < 600 ? 844 : 900 } });
  if (process.env.E2E_VERCEL_AUTH === "1" && process.env.VERCEL_OIDC_TOKEN) {
    const token = process.env.VERCEL_OIDC_TOKEN;
    await kctx.route(`${BASE}/**`, (route) => route.continue({ headers: { ...route.request().headers(), "x-vercel-trusted-oidc-idp-token": token } }));
  }
  const k = await kctx.newPage();
  k.on("console", (m) => m.type() === "error" && errors.push(m.text()));
  k.on("pageerror", (e) => errors.push(`pageerror: ${e.message}`));
  const clip = (head, meta, body) => `${head}\r\n${meta}\r\n\r\n${body}\r\n==========\r\n`;
  const CLIPS =
    "\uFEFF" +
    clip("Atomic Habits (Clear, James)", "- Your Highlight on page 27 | Location 345-48 | Added on Monday, 3 June 2024 08:15:02", "You do not rise to the level of your goals.") +
    clip("Atomic Habits (Clear, James)", "- Your Highlight on page 27 | Location 345-52 | Added on Monday, 3 June 2024 08:15:40", "You do not rise to the level of your goals. You fall to the level of your systems.") +
    clip("Atomic Habits (Clear, James)", "- Your Note on page 27 | Location 350 | Added on Monday, 3 June 2024 08:16:00", "Systems over goals: build the routine first.") +
    clip("Atomic Habits (Clear, James)", "- Your Bookmark on page 30 | Location 400 | Added on Monday, 3 June 2024 08:17:00", "") +
    clip("Dune (Frank Herbert)", "- Your Highlight on page 8 | Location 90-90 | Added on Tuesday, 4 June 2024 21:00:00", "Fear is the mind-killer.");
  // Again, with the Dune highlight extended and one new highlight.
  const MORE =
    CLIPS +
    clip("Dune (Frank Herbert)", "- Your Highlight on page 8 | Location 90-92 | Added on Tuesday, 4 June 2024 21:04:00", "Fear is the mind-killer. Fear is the little-death that brings total obliteration.") +
    clip("Dune (Frank Herbert)", "- Your Highlight on page 9 | Location 95-95 | Added on Tuesday, 4 June 2024 21:05:00", "I will face my fear.");
  const RMD = ["---", 'title: "Design Study"', "output: html_document", "---", "", "# Introduction", "", "A study design names its outcome before any data are collected.", "", "```{r}", "# sample size", "n <- 120", "```"].join("\n");
  const R_SCRIPT = ["# Load the survey ----", "# Keep complete rows only.", "df <- na.omit(read.csv('survey.csv'))", "", "# Fit the model ----", "# Income explained by age.", "fit <- lm(income ~ age, data = df)", "summary(fit)"].join("\n");
  try {
    await k.goto(`${BASE}/app`);
    await k.waitForURL(/\/app\/welcome/);
    await k.getByRole("button", { name: /^Classes/ }).click();
    await k.getByRole("button", { name: "Continue", exact: true }).click();
    await k.getByRole("button", { name: /^10 minutes a day/ }).click();
    await k.getByRole("button", { name: "Continue", exact: true }).click();
    await k.getByRole("button", { name: /^Upload files/ }).click();
    await k.waitForURL(/\/app\/import/);
    await k.getByText("Drop your notes, slides, PDFs, docs, photos or whole folders.").waitFor();
    check("the drop zone says where Kindle highlights are", (await k.locator("body").innerText()).includes("My Clippings.txt"));
    await k.locator('[data-testid="file-input"]').setInputFiles([
      { name: "My Clippings.txt", mimeType: "text/plain", buffer: Buffer.from(CLIPS) },
      { name: "survey-model.R", mimeType: "text/plain", buffer: Buffer.from(R_SCRIPT) },
      { name: "design.Rmd", mimeType: "text/plain", buffer: Buffer.from(RMD) },
    ]);
    await k.getByText(/Added \d+ pages? from 3 files/).first().waitFor({ timeout: 20_000 });
    // Everything stored (the library and any journal entries not folded yet), as text.
    const stored = await k.evaluate(async () => {
      const db = await new Promise((resolve, reject) => {
        const req = indexedDB.open("openstudy");
        req.onsuccess = () => resolve(req.result);
        req.onerror = () => reject(req.error);
      });
      try {
        const names = [...db.objectStoreNames];
        const tx = db.transaction(names, "readonly");
        const all = await Promise.all(names.map((n) => new Promise((resolve) => {
          const req = tx.objectStore(n).getAll();
          req.onsuccess = () => resolve(req.result);
          req.onerror = () => resolve([]);
        })));
        return JSON.stringify(all);
      } finally {
        db.close();
      }
    });
    check(
      "Kindle highlights become one page each, bookmarks and shorter versions left out",
      stored.includes('"text":"You do not rise to the level of your goals. You fall to the level of your systems."') &&
        stored.includes('"text":"Systems over goals: build the routine first."') &&
        stored.includes('"suggestedAuthor":"James Clear"') &&
        !stored.includes('"text":"You do not rise to the level of your goals."'),
    );
    check("an R script's comments are read as text, not headings", stored.includes('"heading":"Load the survey"') && stored.includes("Keep complete rows only.") && !stored.includes("# Keep complete rows"));
    await k.locator('[data-testid="file-input"]').setInputFiles({ name: "My Clippings.txt", mimeType: "text/plain", buffer: Buffer.from(MORE) });
    await k.getByText(/Added 2 pages from 1 file/).first().waitFor({ timeout: 20_000 });
    check("importing the clippings again adds only the extended and the new highlight", true);
    await k.goto(`${BASE}/app/sort`);
    await k.getByRole("button", { name: /^Create (study set|all)/ }).first().waitFor({ timeout: 15_000 });
    const titles = await k.locator("input").evaluateAll((els) => els.map((e) => e.value));
    check("Sort groups Kindle highlights by their book", titles.includes("Atomic Habits") && titles.includes("Dune"), titles.filter(Boolean).join(", "));
    const sizes = await k.locator('[data-testid="sort-group"]').evaluateAll((els) => Object.fromEntries(els.map((s) => [s.querySelector("input")?.value ?? "", s.querySelectorAll("li").length])));
    const extendedText = await k.evaluate(() => document.body.innerText.includes("Fear is the mind-killer. Fear is the little"));
    check("an extended Kindle highlight makes the inbox page longer in place", sizes.Dune === 2 && extendedText, JSON.stringify(sizes));
    check("an R Markdown file is named by its front matter title", titles.includes("Design Study") && !titles.includes("Introduction"), titles.filter(Boolean).join(", "));
  } catch (e) {
    check("Kindle and R journey finished", false, String(e).split("\n")[0]);
  } finally {
    await kctx.close();
  }
}

async function pilotJourney() {
  const pctx = await browser.newContext({ viewport: { width: WIDTH, height: WIDTH < 600 ? 844 : 900 }, acceptDownloads: true });
  if (process.env.E2E_VERCEL_AUTH === "1" && process.env.VERCEL_OIDC_TOKEN) {
    const token = process.env.VERCEL_OIDC_TOKEN;
    await pctx.route(`${BASE}/**`, (route) => route.continue({ headers: { ...route.request().headers(), "x-vercel-trusted-oidc-idp-token": token } }));
  }
  const p = await pctx.newPage();
  p.on("console", (m) => m.type() === "error" && errors.push(m.text()));
  p.on("pageerror", (e) => errors.push(`pageerror: ${e.message}`));
  const sent = [];
  p.on("request", (r) => {
    const body = r.postData();
    if (body) sent.push(body);
  });
  const pText = async () => (await p.locator("body").innerText()).replace(/\s+/g, " ");
  try {
    await p.goto(`${BASE}/app`);
    await p.waitForURL(/\/app\/welcome/);
    await p.getByRole("button", { name: /^Classes/ }).click();
    await p.getByRole("button", { name: "Continue", exact: true }).click();
    await p.getByRole("button", { name: /^10 minutes a day/ }).click();
    await p.getByRole("button", { name: "Continue", exact: true }).click();
    await p.getByRole("button", { name: /^Upload files/ }).click();
    await p.waitForURL(/\/app\/import/);
    check("pilot footer is hidden before joining", (await p.getByTestId("pilot-footer").count()) === 0);
    await p.goto(`${BASE}/app/import?pilot=join`);
    await p.getByText("Pilot recording is on").waitFor();
    check("joining by link turns recording on and clears the link", !new URL(p.url()).search.includes("pilot"));
    await p.evaluate(() => localStorage.setItem("os-debug", "1"));
    await p.locator('[data-testid="file-input"]').setInputFiles({ name: "r-basics.md", mimeType: "text/markdown", buffer: Buffer.from(R_NOTES) });
    await p.getByText(/Added \d+ pages? from 1 file/).first().waitFor({ timeout: 20_000 });
    await p.getByRole("link", { name: "Sort pages" }).click();
    const list = p.getByTestId("shortlist");
    await list.waitFor({ timeout: 15_000 });
    await list.getByRole("button", { name: "Start this drill" }).click();
    await p.waitForURL(/\/app\/learn\//, { timeout: 20_000 });
    await p.getByRole("button", { name: "Check", exact: true }).waitFor({ timeout: 20_000 });
    let typed = 0;
    for (let step = 0; step < 80; step++) {
      const body = await pText();
      if (/ done /.test(body) && /Accuracy/.test(body) && !(await p.locator('[role="status"]').count())) break;
      const ex = await p.evaluate(() => window.__osEx);
      const answer = ex?.answer ?? ex?.target ?? "";
      if (await p.getByLabel("Your answer").isVisible().catch(() => false)) {
        await p.getByLabel("Your answer").fill(answer || "x");
        typed++;
        await p.getByRole("button", { name: "Check", exact: true }).click();
      } else if (await p.getByRole("button", { name: "Compare with the source" }).isVisible().catch(() => false)) {
        await p.getByLabel("Your explanation").fill("I would use this to look at a data set in R for class.");
        await p.getByRole("button", { name: "Compare with the source" }).click();
        await p.getByRole("button", { name: "Got it" }).click();
      } else if (/^.{0,40}Match the pairs/.test(body)) {
        const tiles = await p.locator("button.tile").all();
        const half = tiles.length / 2;
        for (let i = 0; i < half; i++)
          for (let j = half; j < tiles.length; j++) {
            if (!(await tiles[i].isEnabled()) || !(await tiles[j].isEnabled())) continue;
            await tiles[i].click();
            await tiles[j].click();
            await p.waitForTimeout(450);
            if (!(await tiles[i].isEnabled())) break;
          }
      } else if (await p.locator("button.chip:not(.is-used)").first().isVisible().catch(() => false)) {
        const chips = p.locator("button.chip:not(.is-used)");
        const want = ex?.answers?.[0];
        const match = want ? chips.filter({ hasText: want }) : chips;
        await ((await match.count()) ? match.first() : chips.first()).click();
        const c = p.getByRole("button", { name: "Check", exact: true });
        if (await c.isEnabled()) await c.click();
        else continue;
      } else {
        const tiles = p.locator("button.tile");
        const pick = answer ? tiles.filter({ hasText: answer }) : tiles;
        await ((await pick.count()) ? pick.first() : tiles.first()).click();
        await p.getByRole("button", { name: "Check", exact: true }).click();
      }
      await p.locator('[role="status"]').waitFor({ timeout: 5000 }).catch(() => undefined);
      await p.getByRole("button", { name: "Continue", exact: true }).click();
    }
    check("pilot drill plays to the end with a typed answer", /Accuracy/.test(await pText()) && typed > 0, `${typed} typed`);
    await p.goto(`${BASE}/app/import`);
    await p.getByText("Pilot recording is on").waitFor();
    // Let the last change settle into storage before reading the download.
    await p.waitForTimeout(500);
    const [dl] = await Promise.all([p.waitForEvent("download"), p.getByRole("button", { name: "Download pilot data" }).click()]);
    const { readFile } = await import("node:fs/promises");
    const raw = await readFile(await dl.path(), "utf8");
    const data = JSON.parse(raw);
    const names = data.events.map((e) => e.name);
    const has = (n) => names.includes(n);
    check(
      "pilot download has the capture, shortlist and drill events",
      ["capture_selected", "capture_finished", "shortlist_shown", "shortlist_started", "drill_started", "first_production_submitted", "drill_finished"].every(has),
      names.join(","),
    );
    const shown = data.events.find((e) => e.name === "shortlist_shown");
    const drill = data.events.find((e) => e.name === "drill_started");
    check("the drill is linked to the shortlist that started it", !!shown && drill?.props?.shortlist === shown.props.shortlist && shown.props.count >= 1);
    check("the shortlist is linked to its import batch", shown?.props?.batch === data.events.find((e) => e.name === "capture_selected")?.props?.batch);
    const today = Object.keys(data.studyDays);
    check("a finished drill with a typed answer counts as a study day", today.length === 1 && data.studyDays[today[0]] >= 1, JSON.stringify(data.studyDays));
    const leaks = ["data frame", "dplyr", "r-basics", "head(df)", "tidyverse", "R Basics"].filter((w) => raw.toLowerCase().includes(w.toLowerCase()));
    check("the pilot download holds no page text, answers or file names", leaks.length === 0, leaks.join(", "));
    // Names only the pilot log uses ("shortlist_started" is also an ordinary app event, sent when accounts are up).
    const uploaded = sent.filter((b) => /capture_selected|drill_started|first_production_submitted|drill_finished|pilotRuns/.test(b));
    check("no pilot data is sent anywhere", uploaded.length === 0, `${uploaded.length} requests`);
    await p.getByRole("button", { name: "Stop recording" }).click();
    await p.getByText("Pilot recording is off").waitFor();
    await p.reload();
    await p.getByText("Pilot recording is off").waitFor();
    check("stopping recording sticks after a reload", true);
    const backup = await p.evaluate(async () => {
      const db = await new Promise((resolve, reject) => {
        const r = indexedDB.open("openstudy");
        r.onsuccess = () => resolve(r.result);
        r.onerror = () => reject(r.error);
      });
      try {
        return await new Promise((resolve) => {
          const g = db.transaction("library").objectStore("library").get("library-v1");
          g.onsuccess = () => resolve(Object.keys(g.result?.webStudy?.pilot ?? {}).length);
          g.onerror = () => resolve(-1);
        });
      } finally {
        db.close();
      }
    });
    check("pilot events are stored on the device", backup >= 7, `${backup} stored`);
  } finally {
    await pctx.close();
  }
}

const failed = results.filter((r) => !r.ok).length;
console.log(`\n${results.length - failed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);

async function lateAnswerJourney() {
  const lctx = await browser.newContext({ viewport: { width: WIDTH, height: WIDTH < 600 ? 844 : 900 } });
  if (process.env.E2E_VERCEL_AUTH === "1" && process.env.VERCEL_OIDC_TOKEN) {
    const token = process.env.VERCEL_OIDC_TOKEN;
    await lctx.route(`${BASE}/**`, (route) => route.continue({ headers: { ...route.request().headers(), "x-vercel-trusted-oidc-idp-token": token } }));
  }
  const day = new Date("2026-03-02T10:00:00").getTime();
  await lctx.clock.install({ time: day });
  const practice = await lctx.newPage();
  const other = await lctx.newPage();
  const remember = async (q, a) => {
    await other.goto(`${BASE}/app/remember?q=${encodeURIComponent(q)}&a=${encodeURIComponent(a)}`);
    await other.getByRole("button", { name: "Remember" }).click();
    await other.getByText("Saved. First quiz tomorrow.").waitFor();
  };
  await remember("Capital of Peru?", "Lima");
  await practice.goto(`${BASE}/app/practice`);
  await practice.getByText("Nothing due.").waitFor();
  // The next day, with the page still open, another answer comes in: from another tab here, from the account in real use.
  await lctx.clock.setSystemTime(day + 86_400_000);
  await remember("Speed of light?", "About 186,000 miles per second");
  const opened = await practice.getByText("Capital of Peru?").waitFor({ timeout: 10_000 }).then(() => true, () => false);
  check("Practice with nothing due opens the quiz when an answer comes in", opened);
  await lctx.close();
}

async function proofJourney() {
  const qctx = await browser.newContext({ viewport: { width: WIDTH, height: WIDTH < 600 ? 844 : 900 } });
  if (process.env.E2E_SCHEME === "dark") await qctx.addInitScript(() => localStorage.setItem("openstudy.theme", "dark"));
  if (process.env.E2E_VERCEL_AUTH === "1" && process.env.VERCEL_OIDC_TOKEN) {
    const token = process.env.VERCEL_OIDC_TOKEN;
    await qctx.route(`${BASE}/**`, (route) => route.continue({ headers: { ...route.request().headers(), "x-vercel-trusted-oidc-idp-token": token } }));
  }
  const p = await qctx.newPage();
  p.on("console", (m) => m.type() === "error" && errors.push(m.text()));
  p.on("pageerror", (e) => errors.push(`pageerror: ${e.message}`));
  const pText = async () => (await p.locator("body").innerText()).replace(/\s+/g, " ");
  let now = new Date("2026-03-02T10:00:00").getTime();
  await p.clock.install({ time: now });
  const stored = () =>
    p.evaluate(async () => {
      const db = await new Promise((res, rej) => {
        const q = indexedDB.open("openstudy");
        q.onsuccess = () => res(q.result);
        q.onerror = () => rej(q.error);
      });
      const lib = await new Promise((res) => {
        const q = db.transaction("library").objectStore("library").get("library-v1");
        q.onsuccess = () => res(q.result);
      });
      db.close();
      return { cards: lib.cards, exposures: lib.webStudy?.exposures ?? {}, proofs: Object.values(lib.webStudy?.proofs ?? {}), projects: lib.projects };
    });
  // Answers the open question right (a typed answer typed in full): "typed", "more" (a chip question
  // with chips still to place) or "answered".
  const answerOne = async () => {
    const body = await pText();
    const ex = await p.evaluate(() => window.__osEx);
    const answer = ex?.answer ?? ex?.target ?? "";
    if (await p.getByLabel("Your answer").isVisible().catch(() => false)) {
      await p.getByLabel("Your answer").fill(answer || "x");
      await p.getByRole("button", { name: "Check", exact: true }).click();
      return "typed";
    } else if (await p.getByRole("button", { name: "Compare with the source" }).isVisible().catch(() => false)) {
      await p.getByLabel("Your explanation").fill("I would use this to look at a data set in R for class.");
      await p.getByRole("button", { name: "Compare with the source" }).click();
      await p.getByRole("button", { name: "Got it" }).click();
    } else if (/^.{0,40}Match the pairs/.test(body)) {
      const tiles = await p.locator("button.tile").all();
      const half = tiles.length / 2;
      for (let i = 0; i < half; i++)
        for (let j = half; j < tiles.length; j++) {
          if (!(await tiles[i].isEnabled()) || !(await tiles[j].isEnabled())) continue;
          await tiles[i].click();
          await tiles[j].click();
          await p.waitForTimeout(450);
          if (!(await tiles[i].isEnabled())) break;
        }
    } else if (await p.locator("button.chip:not(.is-used)").first().isVisible().catch(() => false)) {
      const chips = p.locator("button.chip:not(.is-used)");
      const want = ex?.answers?.[0];
      const match = want ? chips.filter({ hasText: want }) : chips;
      await ((await match.count()) ? match.first() : chips.first()).click();
      const c = p.getByRole("button", { name: "Check", exact: true });
      if (await c.isEnabled()) await c.click();
      else return "more";
    } else if (ex?.type === "tf") {
      await p.getByRole("button", { name: ex.truth ? /True/ : /False/ }).click();
      await p.getByRole("button", { name: "Check", exact: true }).click();
    } else {
      const tiles = p.locator("button.tile");
      const pick = answer ? tiles.filter({ hasText: answer }) : tiles;
      await ((await pick.count()) ? pick.first() : tiles.first()).click();
      const c = p.getByRole("button", { name: "Check", exact: true });
      if (await c.isVisible().catch(() => false)) await c.click();
    }
    return "answered";
  };
  // Plays the open drill to its end, answering everything right (typed answers typed in full).
  const playToEnd = async () => {
    let typed = 0;
    await p.getByRole("button", { name: "Check", exact: true }).waitFor({ timeout: 20_000 });
    for (let step = 0; step < 80; step++) {
      const body = await pText();
      if (/Accuracy/.test(body) && !(await p.locator('[role="status"]').count())) break;
      const r = await answerOne();
      if (r === "more") continue;
      if (r === "typed") typed++;
      await p.locator('[role="status"]').waitFor({ timeout: 5000 }).catch(() => undefined);
      const cont = p.getByRole("button", { name: "Continue", exact: true });
      if (await cont.isVisible().catch(() => false)) await cont.click();
    }
    return typed;
  };
  try {
    await p.goto(`${BASE}/app`);
    await p.waitForURL(/\/app\/welcome/);
    await p.getByRole("button", { name: /^Classes/ }).click();
    await p.getByRole("button", { name: "Continue", exact: true }).click();
    await p.getByRole("button", { name: /^10 minutes a day/ }).click();
    await p.getByRole("button", { name: "Continue", exact: true }).click();
    await p.getByRole("button", { name: /^Upload files/ }).click();
    await p.waitForURL(/\/app\/import/);
    await p.evaluate(() => localStorage.setItem("os-debug", "1"));
    await p.locator('[data-testid="file-input"]').setInputFiles({ name: "r-basics.md", mimeType: "text/markdown", buffer: Buffer.from(R_NOTES) });
    await p.getByText(/Added \d+ pages? from 1 file/).first().waitFor({ timeout: 20_000 });
    await p.goto(`${BASE}/app/sort`);
    const group = p.getByTestId("sort-group").first();
    await group.waitFor({ timeout: 20_000 });
    await group.getByRole("button", { name: "Create study set", exact: true }).click();
    await p.waitForURL(/\/app\/learn\//, { timeout: 30_000 });
    await playToEnd();
    // Changes are journaled, then folded into the stored library: wait for the fold.
    let lib = await stored();
    for (let i = 0; i < 40 && !Object.keys(lib.exposures).length; i++) {
      await p.waitForTimeout(250);
      lib = await stored();
    }
    const own = lib.cards.filter((c) => !lib.projects.find((x) => x.id === c.projectId)?.sample);
    const exposed = own.filter((c) => lib.exposures[c.id]);
    check("a first lesson records when each card was first studied, and proves nothing yet", exposed.length > 0 && !lib.proofs.some((a) => a.dueAt), `${exposed.length} exposed, ${lib.proofs.length} attempts`);
    const projectId = exposed[0].projectId;

    // Reviews when due, typed from memory, until one idea is Remembered (at most five reviews).
    let reviews = 0;
    let typedInReviews = 0;
    const startDay = now;
    for (; reviews < 5; reviews++) {
      lib = await stored();
      const dues = lib.cards.filter((c) => lib.exposures[c.id] && c.srs.state !== "new").map((c) => Date.parse(c.srs.due));
      if (!dues.length) break;
      // The next due time, and never under a day later.
      now = Math.max(Math.min(...dues), now + 86_400_000) + 3_600_000;
      await p.clock.setSystemTime(now);
      await p.goto(`${BASE}/app/practice`);
      typedInReviews += await playToEnd();
      await p.waitForTimeout(1000);
      lib = await stored();
      const counted = lib.proofs.filter((a) => a.dueAt && !a.assisted && a.verdict === "correct");
      const days = new Set(counted.map((a) => a.day));
      if (days.size >= 2 && (now - startDay) >= 8 * 86_400_000) break;
    }
    lib = await stored();
    check("reviews of studied cards ask for answers typed from memory, recorded when due and unaided", typedInReviews > 0 && lib.proofs.some((a) => a.dueAt && !a.assisted && a.verdict === "correct"), `${reviews + 1} reviews, ${typedInReviews} typed`);
    await p.goto(`${BASE}/app/p/${projectId}`);
    // A set's first visit asks what to focus on; closing it means everything.
    const everything = p.getByRole("button", { name: "Everything", exact: true });
    await everything.waitFor({ timeout: 5000 }).catch(() => undefined);
    if (await everything.isVisible().catch(() => false)) await everything.click();
    await p.getByRole("button", { name: "View practice evidence" }).click();
    const sheet = p.getByRole("dialog", { name: "Practice evidence" });
    await sheet.waitFor();
    const sheetText = (await sheet.innerText()).replace(/\s+/g, " ");
    check("the evidence sheet shows an idea Remembered with its date", /Remembered (Jan|Feb|Mar|Apr) \d+/.test(sheetText), sheetText.slice(0, 200));
    check("the evidence sheet says application practice is not available yet", sheetText.includes("Application practice unavailable"));
    await shot(`evidence-${process.env.E2E_SCHEME === "dark" ? "dark" : "light"}`, p);

    // Review round 2: with the source sheet open, Enter does not move the drill on underneath it, and
    // moving on closes the sheet (it never shows the next question's source).
    lib = await stored();
    const nextDue = lib.cards.filter((c) => lib.exposures[c.id] && c.srs.state !== "new").map((c) => Date.parse(c.srs.due));
    now = Math.max(Math.max(...nextDue), now + 86_400_000) + 3_600_000;
    await p.clock.setSystemTime(now);
    await p.goto(`${BASE}/app/practice`);
    await p.getByRole("button", { name: "Check", exact: true }).waitFor({ timeout: 20_000 });
    let sourceChecked = "";
    for (let step = 0; step < 15 && !sourceChecked; step++) {
      if ((await answerOne()) === "more") continue;
      await p.locator('[role="status"]').waitFor({ timeout: 5000 }).catch(() => undefined);
      const from = p.getByRole("button", { name: /^From / });
      if (await from.isVisible().catch(() => false)) {
        const before = await p.evaluate(() => window.__osEx?.id);
        await from.click();
        const src = p.getByRole("dialog", { name: "Source page" });
        await src.waitFor();
        await p.keyboard.press("Enter");
        await p.waitForTimeout(400);
        const after = await p.evaluate(() => window.__osEx?.id);
        const open = await src.isVisible();
        await src.getByRole("button", { name: "Close" }).last().click();
        await src.waitFor({ state: "detached" });
        await p.getByRole("button", { name: "Continue", exact: true }).click();
        await p.waitForTimeout(300);
        sourceChecked = before === after && open && !(await src.isVisible()) ? "ok" : `before ${before}, after ${after}, open ${open}`;
      } else {
        const cont = p.getByRole("button", { name: "Continue", exact: true });
        if (await cont.isVisible().catch(() => false)) await cont.click();
      }
    }
    check("with the source sheet open, Enter does not move the drill on, and Continue closes the sheet", sourceChecked === "ok", sourceChecked || "no source shown");
  } finally {
    await qctx.close();
  }
}
