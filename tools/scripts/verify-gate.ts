// SPDX-License-Identifier: MIT
// SPDX-FileCopyrightText: 2026 The agent-permission-packs Authors

// Check every pack a PR moves to checked or verified. Run from the BASE branch's checkout so a PR cannot change the rules.
// Usage: tsx tools/scripts/verify-gate.ts --root <pr checkout> --base <base sha> --author <login> --approvals a,b
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { parseArgs } from "node:util";
import { parse as parseYaml } from "yaml";
import { loadTestsFile } from "../../src/core/tests-file.js";
import { loadPackFile, validatePack } from "../../src/core/validate.js";
import { type Reviewers, verifyGate } from "../../src/core/verify-gate.js";

const { values } = parseArgs({
  options: {
    root: { type: "string" },
    base: { type: "string" },
    author: { type: "string" },
    approvals: { type: "string", default: "" },
  },
});
const root = values.root ?? ".";
const base = values.base ?? "";
if (!/^[0-9a-f]{7,40}$/.test(base)) throw new Error("--base must be a commit sha");
const author = values.author ?? "";
const reviewers = parseYaml(readFileSync(".github/reviewers.yaml", "utf8")) as Reviewers;
const approvals = values.approvals
  .split(",")
  .map((s) => s.trim())
  .filter(Boolean);

const changed = execFileSync(
  "git",
  ["-C", root, "diff", "--name-only", `${base}...HEAD`, "--", "packs/"],
  { encoding: "utf8" },
)
  .split("\n")
  .filter((f) => /^packs\/(mcp|cli)\/[^/]+\/pack\.yaml$/.test(f));

let failed = false;
for (const file of changed) {
  const after = loadPackFile(join(root, file));
  if (!after.pack) continue; // validate.yml reports invalid packs
  let before: import("../../src/core/model.js").Pack | undefined;
  try {
    before = validatePack(
      file,
      parseYaml(execFileSync("git", ["-C", root, "show", `${base}:${file}`], { encoding: "utf8" })),
    ).pack;
  } catch {
    before = undefined; // new pack
  }
  const cases = loadTestsFile(join(root, file.replace(/pack\.yaml$/, "tests.yaml"))).cases ?? [];
  const evidencePath = join(root, file.replace(/pack\.yaml$/, "behaviour.yaml"));
  const evidence = existsSync(evidencePath)
    ? (
        parseYaml(readFileSync(evidencePath, "utf8")) as {
          tools: Record<string, { class: string; result: string }>;
        }
      ).tools
    : undefined;
  const r = verifyGate({
    before,
    after: after.pack,
    cases,
    prAuthor: author,
    evidence,
    approvals,
    reviewers,
  });
  if (!r.applies) continue;
  const what = after.pack.status === "checked" ? "check" : "verification";
  console.log(`${file}: ${what} ${r.ok ? "OK" : "blocked"}`);
  for (const p of r.problems) console.log(`  - ${p}`);
  if (!r.ok) failed = true;
}
process.exit(failed ? 1 : 0);
