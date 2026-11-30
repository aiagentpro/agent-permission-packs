// SPDX-License-Identifier: MIT
// SPDX-FileCopyrightText: 2026 The agent-permission-packs Authors

import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

describe("launch finding", () => {
  it("re-runs on the committed seed list and packs and gives the committed numbers", () => {
    const committed = readFileSync("analysis/out/finding.json", "utf8");
    execFileSync("npx", ["tsx", "analysis/finding.ts"], { stdio: "ignore" });
    // If this fails after a pack changed, rerun analysis/finding.ts and commit analysis/out.
    expect(readFileSync("analysis/out/finding.json", "utf8")).toBe(committed);
  }, 60_000);
});
