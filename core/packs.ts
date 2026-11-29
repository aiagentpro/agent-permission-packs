// SPDX-License-Identifier: MIT
// SPDX-FileCopyrightText: 2026 The awesome-agent-permissions Authors

import { existsSync, readdirSync, statSync } from "node:fs";
import { join } from "node:path";
import type { Pack } from "./model.js";
import { type TestCase, loadTestsFile } from "./tests-file.js";
import { type Issue, loadPackFile } from "./validate.js";

export interface LoadedPack {
  dir: string;
  pack?: Pack;
  cases: TestCase[];
  issues: Issue[];
}

const PACK_KINDS = ["mcp", "cli"] as const;

/** Every pack folder under a packs folder (its mcp/ and cli/ subfolders). */
export const listPacksIn = (packsDir: string): string[] => {
  const dirs: string[] = [];
  for (const kind of PACK_KINDS) {
    const base = join(packsDir, kind);
    if (!existsSync(base)) continue;
    for (const name of readdirSync(base).sort()) {
      const dir = join(base, name);
      if (statSync(dir).isDirectory() && existsSync(join(dir, "pack.yaml"))) dirs.push(dir);
    }
  }
  return dirs;
};

/** Every pack folder under packs/mcp and packs/cli. */
export const listPackDirs = (root: string): string[] => listPacksIn(join(root, "packs"));

/** The folder of the pack with this id in a packs folder, or undefined. */
export const findPackDir = (packsDir: string, id: string): string | undefined => {
  for (const kind of PACK_KINDS) {
    const dir = join(packsDir, kind, id);
    if (existsSync(join(dir, "pack.yaml"))) return dir;
  }
  return undefined;
};

/** Load pack.yaml and tests.yaml from a folder. A missing tests.yaml is reported. */
export const loadPackDir = (dir: string): LoadedPack => {
  const { pack, issues } = loadPackFile(join(dir, "pack.yaml"));
  const testsPath = join(dir, "tests.yaml");
  if (!existsSync(testsPath)) {
    return {
      dir,
      pack,
      cases: [],
      issues: [...issues, { file: testsPath, path: "", message: "missing tests.yaml" }],
    };
  }
  const t = loadTestsFile(testsPath);
  return { dir, pack, cases: t.cases ?? [], issues: [...issues, ...t.issues] };
};
