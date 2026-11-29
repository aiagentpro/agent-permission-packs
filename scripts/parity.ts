// SPDX-License-Identifier: MIT
// SPDX-FileCopyrightText: 2026 The awesome-agent-permissions Authors
// Run every pack's tests against every compiled output. --json writes a machine-readable report.
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { COMPILERS } from "../compilers/index.js";
import { type ParityReport, formatParity, runParity } from "../compilers/parity.js";
import { listPackDirs, loadPackDir } from "../core/packs.js";
import { checkCasesAgainstReference, unknownToolCases } from "../core/tests-file.js";
import { formatIssue } from "../core/validate.js";

const jsonOut = (() => {
  const i = process.argv.indexOf("--json");
  return i >= 0 ? (process.argv[i + 1] ?? "parity-report.json") : undefined;
})();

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
  const driftReport = `drift/${loaded.pack.id}.json`;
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
if (!reports.length) console.log("no packs yet");
process.exit(failed ? 1 : 0);
