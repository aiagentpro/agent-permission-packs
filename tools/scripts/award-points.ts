// SPDX-License-Identifier: MIT
// SPDX-FileCopyrightText: 2026 The agent-permission-packs Authors

// After a PR merges, add its points to contributors.json. Runs on trusted code (push to the default branch).
// Usage: tsx tools/scripts/award-points.ts --author <login> --from <sha> --to <sha>
import { execFileSync } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";
import { parseArgs } from "node:util";
import { parse as parseYaml } from "yaml";
import {
  type Contributor,
  type PointsTable,
  addPoints,
  pointsFor,
} from "../../src/core/verify-gate.js";

const { values } = parseArgs({
  options: { author: { type: "string" }, from: { type: "string" }, to: { type: "string" } },
});
const sha = /^[0-9a-f]{7,40}$/;
if (!values.author || !/^[A-Za-z0-9-]{1,39}$/.test(values.author))
  throw new Error("--author must be a GitHub login");
if (!sha.test(values.from ?? "") || !sha.test(values.to ?? ""))
  throw new Error("--from and --to must be commit shas");
const git = (...a: string[]) => execFileSync("git", a, { encoding: "utf8" });
const table = (parseYaml(readFileSync("config/points.yaml", "utf8")) as { points: PointsTable })
  .points;

const files = git("diff", "--name-status", `${values.from}..${values.to}`, "--", "packs/")
  .split("\n")
  .filter(Boolean);
const added = files.filter((l) => /^A\tpacks\/[^/]+\/[^/]+\/pack\.yaml$/.test(l)).length;
let verified = 0;
let author = 0;
let tests = 0;
for (const line of files) {
  const [status, file] = line.split("\t");
  if (!file) continue;
  if (status === "M" && file.endsWith("pack.yaml")) {
    const before = git("show", `${values.from}:${file}`);
    const after = git("show", `${values.to}:${file}`);
    if (/^status: verified$/m.test(after) && !/^status: verified$/m.test(before)) {
      if (/^verified_by_author: true$/m.test(after)) author++;
      else verified++;
    }
  }
  if (file.endsWith("tests.yaml")) {
    tests += git("diff", `${values.from}..${values.to}`, "--", file)
      .split("\n")
      .filter((l) => /^\+\s+- \{/.test(l)).length;
  }
}
const change = {
  newPacks: added,
  verifiedPacks: verified,
  authorVerifications: author,
  driftFixes: 0,
  testCasesAdded: tests,
};
const points = pointsFor(table, change);
if (points === 0) process.exit(0);
const list = JSON.parse(readFileSync(".github/contributors.json", "utf8")) as Contributor[];
const updated = addPoints(
  list,
  values.author,
  points,
  change,
  new Date().toISOString().slice(0, 10),
);
writeFileSync(".github/contributors.json", `${JSON.stringify(updated, null, 2)}\n`);
console.log(`${values.author}: +${points} points`);
