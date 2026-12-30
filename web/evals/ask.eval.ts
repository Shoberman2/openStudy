import { it } from "vitest";
import { runAsk } from "./ask";
import { save } from "./harness";

it("answers questions from made-up notes", async () => save("ask", await runAsk()));
