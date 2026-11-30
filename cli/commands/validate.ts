// SPDX-License-Identifier: MIT
// SPDX-FileCopyrightText: 2026 The awesome-agent-permissions Authors

import { existsSync, statSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import { findPackDir, listPacksIn, loadPackDir } from "../../core/packs.js";
import { caseLabel, unknownToolCases } from "../../core/tests-file.js";
import { type Issue, formatIssue } from "../../core/validate.js";
import { type Command, type CommandContext, emit } from "../command.js";
import { resolvePacksDir } from "../context.js";
import { EXIT, UsageError } from "../exit-codes.js";
import { displayPath, resolvePath } from "../paths.js";

export interface PackReport {
  id: string;
  dir: string;
  ok: boolean;
  issues: Issue[];
}

const looksLikePath = (arg: string): boolean =>
  arg.includes("/") || arg.includes("\\") || arg.startsWith(".") || arg.endsWith(".yaml");

/** A pack id (looked up in the packs folder) or a path to a pack folder or its pack.yaml. */
export const resolvePackArg = (arg: string, packsDir: string, ctx: CommandContext): string => {
  const { io } = ctx;
  if (looksLikePath(arg) || existsSync(join(resolvePath(arg, io.cwd, io), "pack.yaml"))) {
    const p = resolvePath(arg, io.cwd, io);
    if (existsSync(p) && statSync(p).isFile() && basename(p) === "pack.yaml") return dirname(p);
    if (existsSync(join(p, "pack.yaml"))) return p;
    throw new UsageError(`no pack.yaml at '${arg}'`);
  }
  const dir = findPackDir(packsDir, arg);
  if (!dir)
    throw new UsageError(
      `no pack named '${arg}' in ${displayPath(packsDir, io.cwd, io)}; pass a pack id or a path to a pack folder`,
    );
  return dir;
};

/** Schema, lints and tests.yaml for one pack folder, plus cases naming tools the pack lacks. */
export const validatePackDir = (dir: string): PackReport => {
  const loaded = loadPackDir(dir);
  const issues = [...loaded.issues];
  if (loaded.pack) {
    const testsFile = join(dir, "tests.yaml");
    for (const c of unknownToolCases(loaded.pack, loaded.cases)) {
      issues.push({
        file: testsFile,
        path: `cases.${loaded.cases.indexOf(c)}`,
        message: `case '${caseLabel(c)}' uses tool '${c.tool}', which is not in this pack; fix the name, or start it with __unknown for a deliberate unknown-tool case`,
      });
    }
  }
  return { id: loaded.pack?.id ?? basename(dir), dir, ok: issues.length === 0, issues };
};

export const validateCommand: Command = {
  name: "validate",
  summary: "Check a pack's schema, lints, version ranges and tests.yaml",
  usage: "validate <pack-id | path> | --all",
  options: { all: { type: "boolean" } },
  optionHelp: ["  --all   validate every pack (what CI runs)"],
  async run(ctx) {
    const { io } = ctx;
    const packsDir = resolvePacksDir(io, ctx.packsDir);
    let dirs: string[];
    if (ctx.values.all) {
      if (ctx.positionals.length) throw new UsageError("pass a pack or --all, not both");
      dirs = listPacksIn(packsDir);
    } else {
      if (ctx.positionals.length !== 1)
        throw new UsageError("validate needs one pack id or path, or --all");
      dirs = [resolvePackArg(ctx.positionals[0] as string, packsDir, ctx)];
    }

    const shown = (p: string) => displayPath(p, io.cwd, io);
    const reports = dirs.map(validatePackDir).map((r) => ({
      ...r,
      dir: shown(r.dir),
      issues: r.issues.map((i) => ({ ...i, file: shown(i.file) })),
    }));
    const invalid = reports.filter((r) => !r.ok);

    const lines: string[] = [];
    if (!reports.length) lines.push(`no packs found in ${shown(packsDir)}`);
    for (const r of reports) {
      if (r.ok) lines.push(`ok       ${r.id}`);
      else {
        lines.push(`invalid  ${r.id}`);
        for (const i of r.issues) lines.push(`  ${formatIssue(i)}`);
      }
    }
    if (reports.length > 1 || ctx.values.all)
      lines.push(`${reports.length - invalid.length} valid, ${invalid.length} invalid`);

    emit(ctx, { ok: invalid.length === 0, packs: reports }, lines.join("\n"));
    return invalid.length ? EXIT.validation : EXIT.ok;
  },
};
