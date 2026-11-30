// SPDX-License-Identifier: MIT
// SPDX-FileCopyrightText: 2026 The awesome-agent-permissions Authors

// Runs the real entry point in a child process: shebang, argv and exit codes end to end.
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const entry = fileURLToPath(new URL("./index.ts", import.meta.url));

const cli = (...args: string[]) =>
  spawnSync(process.execPath, ["--import", "tsx", entry, ...args], { encoding: "utf8" });

describe("cli entry point", () => {
  it("starts with a node shebang so npm can link it as a bin", () => {
    expect(readFileSync(entry, "utf8").split("\n")[0]).toBe("#!/usr/bin/env node");
  });

  it("exits 0 for --version and 1 for an unknown command", () => {
    const ok = cli("--version");
    expect(ok.status).toBe(0);
    expect(ok.stdout.trim()).toMatch(/^\d+\.\d+\.\d+/);
    const bad = cli("frobnicate");
    expect(bad.status).toBe(1);
    expect(bad.stderr).toMatch(/unknown command/);
  });
});
