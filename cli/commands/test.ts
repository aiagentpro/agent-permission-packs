// SPDX-License-Identifier: MIT
// SPDX-FileCopyrightText: 2026 The awesome-agent-permissions Authors

import { COMPILERS, compilerFor } from "../../compilers/index.js";
import { type ParityReport, formatParity, runParity } from "../../compilers/parity.js";
import { listPacksIn, loadPackDir } from "../../core/packs.js";
import { loadTargets } from "../../core/targets.js";
import { checkCasesAgainstReference } from "../../core/tests-file.js";
import { formatIssue } from "../../core/validate.js";
import { type Command, emit } from "../command.js";
import { resolvePacksDir } from "../context.js";
import { EXIT, UsageError } from "../exit-codes.js";
import { resolvePackArg } from "./validate.js";

export const testCommand: Command = {
  name: "test",
  summary: "Run a pack's tests.yaml against every compiled output",
  usage: "test <pack-id | path> | --all [--target <t>]",
  options: { all: { type: "boolean" }, target: { type: "string" } },
  optionHelp: [
    "  --all          test every pack (what CI runs)",
    "  --target <t>   only this target: claude-code, codex, cursor-cli, cursor-ide, cedar or rego",
  ],
  async run(ctx) {
    const packsDir = resolvePacksDir(ctx.io, ctx.packsDir);
    let dirs: string[];
    if (ctx.values.all) {
      if (ctx.positionals.length) throw new UsageError("pass a pack or --all, not both");
      dirs = listPacksIn(packsDir);
    } else {
      if (ctx.positionals.length !== 1)
        throw new UsageError("test needs one pack id or path, or --all");
      dirs = [resolvePackArg(ctx.positionals[0] as string, packsDir, ctx)];
    }
    const target = ctx.values.target as string | undefined;
    const compilers = target ? [compilerFor(target)] : COMPILERS;
    const targets = loadTargets();

    const reports: (ParityReport & { problems: string[] })[] = [];
    for (const dir of dirs) {
      const loaded = loadPackDir(dir);
      if (!loaded.pack) {
        reports.push({
          pack: dir,
          ok: false,
          targets: [],
          problems: loaded.issues.map(formatIssue),
        });
        continue;
      }
      if (loaded.pack.kind === "cli") continue;
      const problems = checkCasesAgainstReference(loaded.pack, loaded.cases)
        .filter((r) => !r.ok)
        .map(
          (r) =>
            `tests.yaml: '${r.case.profile} ${r.case.tool}' expects ${r.case.expect}, but the pack gives ${r.got} (${r.reason})`,
        );
      const parity = await runParity(loaded.pack, loaded.cases, compilers, targets);
      reports.push({ ...parity, ok: parity.ok && problems.length === 0, problems });
    }
    const ok = reports.every((r) => r.ok);
    const skipped = reports.flatMap((r) =>
      r.targets.filter((t) => t.status === "skipped").map((t) => `${t.target}: ${t.reason}`),
    );
    const text = [
      ...reports.map((r) => [formatParity(r), ...r.problems.map((p) => `  ${p}`)].join("\n")),
      ...(skipped.length ? ["", `warning: ${[...new Set(skipped)].join("; ")}`] : []),
    ].join("\n");
    emit(ctx, { ok, packs: reports }, text);
    return ok ? EXIT.ok : EXIT.test;
  },
};
