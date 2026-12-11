// SPDX-License-Identifier: MIT
// SPDX-FileCopyrightText: 2026 The agent-permission-packs Authors

import { execFileSync } from "node:child_process";
import { readFileSync, readdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

describe("launch finding", () => {
  it("re-runs on the committed seed list and packs and gives the committed numbers", () => {
    const out = "tools/analysis/out";
    const committed = new Map(readdirSync(out).map((f) => [f, readFileSync(join(out, f), "utf8")]));
    let rerun = "";
    try {
      // Through Node itself: on Windows npx is a .cmd file, which execFile cannot start without a shell.
      execFileSync(process.execPath, ["--import", "tsx", "tools/analysis/finding.ts"], {
        stdio: "ignore",
      });
      rerun = readFileSync(join(out, "finding.json"), "utf8");
    } finally {
      // Leave the committed output as it was, whatever the rerun wrote.
      for (const [f, text] of committed) writeFileSync(join(out, f), text);
    }
    // If this fails after a pack changed, rerun tools/analysis/finding.ts and commit tools/analysis/out.
    expect(rerun).toBe(committed.get("finding.json"));
  }, 60_000);
});
