// SPDX-License-Identifier: MIT
// SPDX-FileCopyrightText: 2026 The agent-permission-packs Authors

// Turn drift-results.json into issue files for the workflow: <out>/<pack>.title and <out>/<pack>.md.
// Tool names come from servers, so they are written to files, never interpolated into shell commands.
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { type DriftResult, issueBody, issueTitle } from "../../src/core/drift.js";

const [input = "drift-results.json", out = "drift-issues"] = process.argv.slice(2);
const results = JSON.parse(readFileSync(input, "utf8")) as (DriftResult & { error?: string })[];
mkdirSync(out, { recursive: true });
const changed: string[] = [];
for (const r of results) {
  if (!/^[a-z0-9-]+$/.test(r.pack) || (!r.added.length && !r.removed.length)) continue;
  writeFileSync(join(out, `${r.pack}.title`), issueTitle(r.pack));
  writeFileSync(join(out, `${r.pack}.md`), issueBody(r));
  changed.push(r.pack);
}
writeFileSync(join(out, "changed.txt"), changed.join("\n"));
console.log(changed.length ? `drift in: ${changed.join(", ")}` : "no drift");
