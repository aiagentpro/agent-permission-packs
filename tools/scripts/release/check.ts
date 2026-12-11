// SPDX-License-Identifier: MIT
// SPDX-FileCopyrightText: 2026 The agent-permission-packs Authors

// Release gate and notes. Usage: tsx tools/scripts/release/check.ts <tag> [--notes <file>]
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { parse as parseYaml } from "yaml";
import type { Pack } from "../../../src/core/model.js";
import { listPackDirs, loadPackDir } from "../../../src/core/packs.js";
import { checkRelease, packChanges, releaseNotes } from "./lib.js";

const tag = process.argv[2] ?? "";
const notesIdx = process.argv.indexOf("--notes");
const problems = checkRelease({
  tag,
  packageVersion: (JSON.parse(readFileSync("package.json", "utf8")) as { version: string }).version,
  changelog: readFileSync("CHANGELOG.md", "utf8"),
  driftReports: existsSync("tools/drift")
    ? readdirSync("tools/drift").filter((f) => f.endsWith(".json"))
    : [],
});
for (const p of problems) console.error(`release blocked: ${p}`);
if (problems.length) process.exit(1);

const after = new Map<string, Pack>();
for (const dir of listPackDirs(".")) {
  const p = loadPackDir(dir).pack;
  if (p) after.set(p.id, p);
}
const before = new Map<string, Pack>();
let previous = "";
try {
  previous = execFileSync("git", ["describe", "--tags", "--abbrev=0", `${tag}^`], {
    encoding: "utf8",
    stdio: ["ignore", "pipe", "ignore"],
  }).trim();
} catch {
  previous = "";
}
if (previous) {
  const files = execFileSync("git", ["ls-tree", "-r", "--name-only", previous, "packs/"], {
    encoding: "utf8",
  })
    .split("\n")
    .filter((f) => f.endsWith("/pack.yaml"));
  for (const f of files) {
    try {
      const p = parseYaml(
        execFileSync("git", ["show", `${previous}:${f}`], { encoding: "utf8" }),
      ) as Pack;
      before.set(p.id, p);
    } catch {
      /* skip unreadable */
    }
  }
}
const notes = releaseNotes(
  tag,
  packChanges(before, after),
  [...after.values()].filter((p) => p.status === "verified").length,
  after.size,
);
if (notesIdx >= 0) writeFileSync(process.argv[notesIdx + 1] ?? "release-notes.md", `${notes}\n`);
console.log(notes);
