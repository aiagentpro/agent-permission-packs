// SPDX-License-Identifier: MIT
// SPDX-FileCopyrightText: 2026 The awesome-agent-permissions Authors

import { existsSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { PROFILES, type Pack } from "../core/model.js";
import { listPackDirs, loadPackDir } from "../core/packs.js";
import { type TargetSpec, loadTargets, requireTarget } from "../core/targets.js";
import { formatIssue } from "../core/validate.js";
import type { CompileOptions, CompiledFile, Compiler } from "./types.js";

/** Compile one pack with every given compiler. kind: cli packs wait for v1.1. */
export const compilePack = (
  pack: Pack,
  compilers: Compiler[],
  targets: Record<string, TargetSpec> = loadTargets(),
  opts: CompileOptions = {},
): { compiler: Compiler; file: CompiledFile; profile?: (typeof PROFILES)[number] }[] => {
  if (pack.kind === "cli")
    throw new Error(
      `pack '${pack.id}': CLI packs arrive in v1.1; no compiler supports kind: cli yet`,
    );
  const out: { compiler: Compiler; file: CompiledFile; profile?: (typeof PROFILES)[number] }[] = [];
  for (const compiler of compilers) {
    const spec = requireTarget(compiler.id, targets);
    if (compiler.mode === "all-profiles") {
      out.push({ compiler, file: compiler.compile(pack, "read-only", opts, spec) });
    } else {
      for (const profile of PROFILES)
        out.push({ compiler, file: compiler.compile(pack, profile, opts, spec), profile });
    }
  }
  return out;
};

export interface BuildReport {
  written: string[];
  stale: string[];
  errors: string[];
}

/**
 * Compile every pack into its out/ folder. With check, nothing is written and any
 * difference from the committed files is reported as stale.
 */
export const buildAll = (root: string, compilers: Compiler[], check = false): BuildReport => {
  const report: BuildReport = { written: [], stale: [], errors: [] };
  const targets = loadTargets(join(root, "targets.yaml"));
  for (const dir of listPackDirs(root)) {
    const loaded = loadPackDir(dir);
    if (!loaded.pack) {
      report.errors.push(...loaded.issues.map(formatIssue));
      continue;
    }
    if (loaded.pack.kind === "cli") continue;
    const outDir = join(dir, "out");
    const files = compilePack(loaded.pack, compilers, targets).map((r) => r.file);
    const wanted = new Set(files.map((f) => f.filename));
    for (const f of files) {
      const path = join(outDir, f.filename);
      const current = existsSync(path) ? readFileSync(path, "utf8") : undefined;
      if (current === f.content) continue;
      if (check) report.stale.push(path);
      else {
        mkdirSync(outDir, { recursive: true });
        writeFileSync(path, f.content);
        report.written.push(path);
      }
    }
    if (existsSync(outDir)) {
      for (const name of readdirSync(outDir)) {
        if (wanted.has(name)) continue;
        const path = join(outDir, name);
        if (check) report.stale.push(path);
        else {
          rmSync(path);
          report.written.push(path);
        }
      }
    }
  }
  return report;
};
