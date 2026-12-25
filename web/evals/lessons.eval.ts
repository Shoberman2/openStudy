import { it } from "vitest";
import { save } from "./harness";
import { runLessons } from "./lessons";

it("turns made-up pages into quiz questions", async () => save("lessons", await runLessons()));
