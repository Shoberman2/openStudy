// Lets node read the app's TypeScript engine as it is: imports without an extension find their .ts file.
import { existsSync, readFileSync } from "node:fs";
import { registerHooks } from "node:module";
import { dirname, resolve as path } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

registerHooks({
  load(url, ctx, next) {
    if (!url.endsWith(".json")) return next(url, ctx);
    return { format: "module", shortCircuit: true, source: `export default ${readFileSync(fileURLToPath(url), "utf8")}` };
  },
  resolve(spec, ctx, next) {
    if (/^\.\.?\//.test(spec) && ctx.parentURL?.startsWith("file:")) {
      const base = path(dirname(fileURLToPath(ctx.parentURL)), spec);
      for (const f of [`${base}.ts`, `${base}.tsx`, `${base}/index.ts`]) if (existsSync(f)) return { url: pathToFileURL(f).href, shortCircuit: true };
    }
    return next(spec, ctx);
  },
});
