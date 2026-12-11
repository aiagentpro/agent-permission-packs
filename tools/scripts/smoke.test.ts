// SPDX-License-Identifier: MIT
// SPDX-FileCopyrightText: 2026 The agent-permission-packs Authors

import { execFileSync } from "node:child_process";
import { describe, expect, it } from "vitest";

// Run through Node itself: on Windows npx is a .cmd file, which execFile cannot start without a shell.
const tsx = (...args: string[]) => [process.execPath, ["--import", "tsx", ...args]] as const;

describe("smoke script", () => {
  it("prints the manual checks for the GitHub pack", () => {
    const out = execFileSync(...tsx("tools/scripts/smoke.ts", "github", "--print-only"), {
      encoding: "utf8",
    });
    expect(out).toMatch(/Smoke test for github/);
    expect(out).toMatch(/must run without a prompt/);
    expect(out).toMatch(/\.claude\/settings\.json\s+\(claude-code\)/);
    expect(out).toMatch(/\.codex\/config\.toml\s+\(codex\)/);
  });

  it("rejects an unsafe pack id", () => {
    expect(() =>
      execFileSync(...tsx("tools/scripts/smoke.ts", "../etc"), {
        encoding: "utf8",
        stdio: "pipe",
      }),
    ).toThrow(/unsafe|pack id|invalid/i);
  });
});
