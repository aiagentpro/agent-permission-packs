// SPDX-License-Identifier: MIT
// SPDX-FileCopyrightText: 2026 The agent-permission-packs Authors

import { execFileSync } from "node:child_process";
import { existsSync, readFileSync, statSync } from "node:fs";
import { posix } from "node:path";
import { describe, expect, it } from "vitest";

const tracked = (): string[] => {
  try {
    const out = execFileSync("git", ["ls-files", "-co", "--exclude-standard"], {
      encoding: "utf8",
    });
    // A nested worktree or repository shows up as a folder, not a file; it is not part of this one.
    return out
      .split("\n")
      .filter((f) => f.length > 0 && !f.startsWith("node_modules/"))
      .filter((f) => !existsSync(f) || statSync(f).isFile());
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

  it("keeps doc links pointing at files that exist", () => {
    const broken: string[] = [];
    for (const f of files.filter((x) => x.endsWith(".md"))) {
      const dir = f.includes("/") ? f.slice(0, f.lastIndexOf("/")) : ".";
      // Every relative link: ./x, ../x, folder/ and file.md alike (no scheme, no leading / or #).
      for (const m of readFileSync(f, "utf8").matchAll(/\]\(([^)#\s:]+)(?:#[^)\s]*)?\)/g)) {
        const link = m[1] as string;
        if (link.startsWith("/")) continue;
        const target = `${dir}/${link}`;
        if (!existsSync(target)) broken.push(`${f} -> ${link}`);
      }
    }
    expect(broken).toEqual([]);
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

  it("keeps the paths shell scripts build from their own folder pointing at files that exist", () => {
    // .tools/ is created at run time (install-opa.sh downloads into it), so only its parent must exist.
    const broken = files
      .filter((f) => f.endsWith(".sh"))
      .flatMap((f) =>
        [...readFileSync(f, "utf8").matchAll(/\$\(dirname "\$0"\)\/([^"\s]+)/g)].map((m) => {
          const rel = (m[1] as string).replace(/\/\.tools$/, "/");
          return { f, path: posix.normalize(posix.join(posix.dirname(f), rel)) };
        }),
      )
      .filter(({ path }) => !existsSync(path))
      .map(({ f, path }) => `${f} -> ${path}`);
    expect(broken).toEqual([]);
  });
});
