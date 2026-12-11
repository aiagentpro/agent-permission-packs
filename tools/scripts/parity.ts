// SPDX-License-Identifier: MIT
// SPDX-FileCopyrightText: 2026 The agent-permission-packs Authors

// Run every pack's tests against every compiled output.
//   --json <file>     write a machine-readable report
//   --only a,b        only these pack ids (CI uses this for the packs a PR changed)
//   --summary <file>  append a Markdown table (CI passes $GITHUB_STEP_SUMMARY)
// A drift report in drift/<pack>.json (tools the server no longer lists) also fails the run.
import { appendFileSync, existsSync, readFileSync, writeFileSync } from "node:fs";
import { COMPILERS } from "../../src/compilers/index.js";
import { type ParityReport, formatParity, runParity } from "../../src/compilers/parity.js";
import { listPackDirs, loadPackDir } from "../../src/core/packs.js";
import { checkCasesAgainstReference, unknownToolCases } from "../../src/core/tests-file.js";
import { formatIssue } from "../../src/core/validate.js";

const jsonOut = (() => {
  const i = process.argv.indexOf("--json");
  return i >= 0 ? (process.argv[i + 1] ?? "parity-report.json") : undefined;
})();

const arg = (name: string) => {
  const i = process.argv.indexOf(name);
  return i >= 0 ? process.argv[i + 1] : undefined;
};
const only = arg("--only")
  ?.split(",")
  .map((s) => s.trim())
  .filter(Boolean);
const summaryOut = arg("--summary");

let failed = false;
const reports: ParityReport[] = [];
for (const dir of listPackDirs(process.cwd())) {
  const loaded = loadPackDir(dir);
  if (!loaded.pack) {
    for (const i of loaded.issues) console.error(formatIssue(i));
    failed = true;
    continue;
  }
  if (loaded.pack.kind === "cli") continue;
  if (only && !only.includes(loaded.pack.id)) continue;
  const driftReport = `tools/drift/${loaded.pack.id}.json`;
  if (existsSync(driftReport)) {
    const removed = (JSON.parse(readFileSync(driftReport, "utf8")) as { removed: string[] })
      .removed;
    console.error(
      `${dir}: the server no longer lists ${removed.join(", ")} (${driftReport}); remove or rename them, then delete the report`,
    );
    failed = true;
  }
  for (const c of unknownToolCases(loaded.pack, loaded.cases)) {
    console.error(`${dir}/tests.yaml: case for '${c.tool}', which is not in the pack`);
    failed = true;
  }
  for (const r of checkCasesAgainstReference(loaded.pack, loaded.cases).filter((x) => !x.ok)) {
    console.error(
      `${dir}/tests.yaml: '${r.case.profile} ${r.case.tool}' expects ${r.case.expect} but the reference says ${r.got} (${r.reason})`,
    );
    failed = true;
  }
  const report = await runParity(loaded.pack, loaded.cases, COMPILERS);
  reports.push(report);
  console.log(formatParity(report));
  if (!report.ok) failed = true;
}
if (jsonOut) writeFileSync(jsonOut, `${JSON.stringify(reports, null, 2)}\n`);
if (summaryOut) {
  const rows = reports.flatMap((r) =>
    r.targets.map((t) => {
      const n = (o: (x: string) => boolean) => t.results.filter((x) => o(x.outcome)).length;
      return `| ${r.pack} | ${t.target} | ${t.status} | ${n((o) => o === "equal")} | ${n((o) => o === "stricter")} | ${n((o) => o.startsWith("limit:"))} | ${n((o) => o === "skipped")} | ${n((o) => o === "fail")} |`;
    }),
  );
  appendFileSync(
    summaryOut,
    `## Parity\n\n| Pack | Target | Status | Equal | Stricter | Documented limit | Skipped | Failed |\n| --- | --- | --- | --- | --- | --- | --- | --- |\n${rows.join("\n")}\n`,
  );
}
if (!reports.length) console.log(only ? "no matching packs" : "no packs yet");
process.exit(failed ? 1 : 0);
