import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

type Lockfile = { packages: Record<string, { version?: string }> };

const lockfile = JSON.parse(readFileSync(new URL("../../package-lock.json", import.meta.url), "utf8")) as Lockfile;

describe("installed packages", () => {
  // Before 7.1.1 a crafted command could run other commands on Windows (GHSA-w3gc-668g-rf8f).
  // 7.1.1 itself breaks launchers such as npx.cmd there, which 7.1.2 repairs.
  it("every copy of cross-spawn is 7.1.2 or newer", () => {
    const versions = Object.entries(lockfile.packages)
      .filter(([path]) => path.endsWith("node_modules/cross-spawn"))
      .map(([, entry]) => entry.version ?? "0.0.0");
    const old = versions.filter((version) => {
      const [major, minor, patch] = version.split(/[.-]/).map(Number);
      return major < 7 || (major === 7 && (minor < 1 || (minor === 1 && patch < 2)));
    });
    expect(old).toEqual([]);
  });
});
