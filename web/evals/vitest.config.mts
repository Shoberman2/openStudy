// Runs one test set of the AI's answers (../../evals/studio.json): `npm run eval:ask` or `npm run eval:lessons`.
// It asks the real model and costs money, so it is not part of `npm test`. The free check of the graders is.
import { fileURLToPath } from "node:url";
import { defineConfig } from "vitest/config";
import "../scripts/copy-sample.mjs"; // the generated files the app imports, as before `npm test`

const web = (path: string) => fileURLToPath(new URL(`../${path}`, import.meta.url));

export default defineConfig({
  resolve: { alias: { "@/": web("src/"), "server-only": web("src/test/server-only-stub.ts") } },
  test: { include: ["evals/*.eval.ts"], environment: "node", testTimeout: 290_000, disableConsoleIntercept: true },
});
