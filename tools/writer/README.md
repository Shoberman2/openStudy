# The Lesson Writer

Writes the lessons for new pages by itself, on a Mac, with the Claude plan its owner already has (spec 54.9).

Every 10 minutes it asks OpenStudy whether there are pages no assistant has read. That costs nothing. When there are, it starts Claude Code once per set. Claude reads the pages, looks things up, writes the lessons and connects them with ideas in the other sets.

    ./install.sh            install or update
    ./install.sh --status   what it did, and whether it waits for something
    ./install.sh --remove   take it off

**Before it works:** Claude Code is signed in on the Mac and has the OpenStudy key (Profile, Your assistants), and "Can read your pages and write lessons" is on for that key.

**Only the plan is used.** Before every run it asks Claude Code how it is signed in, which costs nothing. With a key or a Console account, where every run costs money, it starts nothing, says so once, and waits for you to sign in to the plan and run `./install.sh`. When the sign-in has ended, it says so once too, and goes on by itself after the next one.

**It stops by itself** after 20 sets a day. At 85% of the plan's five hour or weekly limit it finishes the set it is on and waits for the reset; at 95%, or as soon as more would cost money, it stops at once. That wait holds until its time has come, also after `./install.sh`. Pages it could not write from twice are left alone until there are other ones. After three empty runs in a row it pauses, says so once, and starts again with `./install.sh`.

**What Claude can reach:** OpenStudy's study tools, web search, and pages of the sites listed in `writer.mjs` (reference works, universities, public offices, journals, publishers and reviews). No files, no commands, none of the Mac's other settings.

Its record is in `~/Library/Application Support/OpenStudy Writer/runs.jsonl`: when, which set, how long, what came of it, and how full the plan was.

`try.mjs` tries a change to the writing guide on real pages without saving anything, on the plan and with the same limits. Both keep to a wait for the plan that either learned of; since you start it yourself, it is outside the 20 sets a day and the pause. `node --test tools/writer/*.test.mjs` runs the tests. They start a stand-in, never the real Claude Code, and show nothing on the screen.
