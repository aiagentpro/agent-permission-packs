// SPDX-License-Identifier: MIT
// SPDX-FileCopyrightText: 2026 The awesome-agent-permissions Authors

import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { tempDir } from "./__fixtures__/io.js";
import { fakeIo } from "./__fixtures__/io.js";
import { PACKS_DIR_ENV, resolvePacksDir } from "./context.js";
import { loadConfig, packageRoot } from "./package.js";

const repoRoot = join(dirname(fileURLToPath(import.meta.url)), "..");

describe("packageRoot", () => {
  it("finds the package from source and from a nested build folder", () => {
    expect(packageRoot()).toBe(repoRoot);
    const fake = tempDir();
    writeFileSync(
      join(fake, "package.json"),
      JSON.stringify({ name: "awesome-agent-permissions" }),
    );
    const nested = join(fake, "dist", "cli");
    mkdirSync(nested, { recursive: true });
    expect(packageRoot(nested)).toBe(fake);
  });

  it("skips other packages on the way up", () => {
    const fake = tempDir();
    writeFileSync(
      join(fake, "package.json"),
      JSON.stringify({ name: "awesome-agent-permissions" }),
    );
    const dep = join(fake, "node_modules", "other");
    mkdirSync(dep, { recursive: true });
    writeFileSync(join(dep, "package.json"), JSON.stringify({ name: "other" }));
    expect(packageRoot(dep)).toBe(fake);
  });
});

describe("resolvePacksDir", () => {
  it("uses the bundled packs by default, not the current directory", () => {
    const io = fakeIo({ cwd: tempDir() });
    expect(resolvePacksDir(io)).toBe(join(repoRoot, "packs"));
  });

  it("honours the env variable, and the flag over the env variable", () => {
    const cwd = tempDir();
    const io = fakeIo({ cwd, env: { [PACKS_DIR_ENV]: "from-env" } });
    expect(resolvePacksDir(io)).toBe(join(cwd, "from-env"));
    expect(resolvePacksDir(io, "from-flag")).toBe(join(cwd, "from-flag"));
  });

  it("expands ~ in the override", () => {
    const io = fakeIo({ env: { [PACKS_DIR_ENV]: "~/packs", HOME: "/h", USERPROFILE: "/h" } });
    expect(resolvePacksDir(io)).toBe(join("/h", "packs"));
  });
});

describe("config", () => {
  it("keeps the package size budget in config", () => {
    const budget = loadConfig("cli.yaml").package_budget as Record<string, number>;
    expect(budget.max_packed_bytes).toBeGreaterThan(0);
    expect(budget.max_unpacked_bytes).toBeGreaterThan(0);
  });
});
