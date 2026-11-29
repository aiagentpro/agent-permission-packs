// SPDX-License-Identifier: MIT
// SPDX-FileCopyrightText: 2026 The awesome-agent-permissions Authors
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const tracked = (): string[] => {
  try {
    const out = execFileSync("git", ["ls-files", "-co", "--exclude-standard"], {
      encoding: "utf8",
    });
    return out.split("\n").filter((f) => f.length > 0 && !f.startsWith("node_modules/"));
  } catch {
    return [];
  }
};

const textFile = (f: string): boolean => !/\.(png|jpg|jpeg|gif|ico|pdf|woff2?)$/i.test(f);

describe("repository hygiene", () => {
  const files = tracked();

  it("never includes private planning files", () => {
    const blocked = files.filter((f) => /(^|\/)[^/]*(PRD|[Ee]pics)[^/]*\.(md|pdf)$/.test(f));
    expect(blocked).toEqual([]);
  });

  it("contains no absolute local paths", () => {
    const hits = files
      .filter(textFile)
      .filter((f) =>
        /\/Users\/[A-Za-z0-9._-]+\/|\/home\/[A-Za-z0-9._-]+\//.test(readFileSync(f, "utf8")),
      );
    expect(hits).toEqual([]);
  });

  it("puts an SPDX header on every TypeScript source file", () => {
    // An executable entry point may start with a shebang; the header then follows on line 2.
    const missing = files
      .filter((f) => f.endsWith(".ts"))
      .filter(
        (f) =>
          !readFileSync(f, "utf8")
            .replace(/^#![^\n]*\n/, "")
            .startsWith("// SPDX-License-Identifier: MIT"),
      );
    expect(missing).toEqual([]);
  });
});
