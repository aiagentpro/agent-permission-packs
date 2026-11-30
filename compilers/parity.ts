// SPDX-License-Identifier: MIT
// SPDX-FileCopyrightText: 2026 The awesome-agent-permissions Authors

import { type ArgSupport, decide, enforceable } from "../core/decide.js";
import {
  type Decision,
  PROFILES,
  type Pack,
  STRICTNESS,
  actionsOf,
  constraintArgs,
} from "../core/model.js";
import { type TargetSpec, loadTargets, requireTarget } from "../core/targets.js";
import { type TestCase, caseLabel, casesFor } from "../core/tests-file.js";
import { compilePack } from "./compile.js";
import { OpaMissingError } from "./rego/engine.js";
import type { CompiledFile, Compiler } from "./types.js";

/** Name used for the generated case that checks a tool missing from the pack. */
export const UNKNOWN_TOOL = "__unknown_tool__";

export type Outcome = "equal" | "stricter" | `limit:${string}` | "skipped" | "fail";

export interface CaseOutcome {
  label: string;
  source: "hand" | "generated";
  profile: string;
  tool: string;
  want: Decision;
  got?: Decision;
  outcome: Outcome;
  note?: string;
}

export interface TargetReport {
  target: string;
  status: "pass" | "fail" | "skipped";
  reason?: string;
  results: CaseOutcome[];
}

export interface ParityReport {
  pack: string;
  ok: boolean;
  targets: TargetReport[];
}

/** Can this target enforce every constraint the case exercises? */
const caseEnforceable = (pack: Pack, c: TestCase, support: ArgSupport): boolean => {
  if (!c.args) return true;
  const constraint = pack.constraints?.[c.tool];
  if (!constraint) return true;
  return constraintArgs(constraint).every(([, rule]) => {
    if (support === "none") return false;
    if (support === "glob" && rule.matches !== undefined) return false;
    return enforceable(rule, support);
  });
};

/** One case per tool per profile, plus one unknown tool per profile. */
export const generatedCases = (pack: Pack): TestCase[] => {
  const tools = [...Object.keys(actionsOf(pack)).sort(), UNKNOWN_TOOL];
  return PROFILES.flatMap((profile) =>
    tools.map((tool) => ({ profile, tool, expect: decide(pack, profile, tool).decision })),
  );
};

const judge = (
  spec: TargetSpec,
  want: Decision,
  got: Decision,
  known: boolean,
): { outcome: Outcome; note?: string } => {
  if (want === got) return { outcome: "equal" };
  for (const l of spec.limits ?? []) {
    if (
      l.from === want &&
      l.to === got &&
      (l.when === "always" || (l.when === "unknown-tool" && !known))
    ) {
      return { outcome: `limit:${l.id}`, note: l.note };
    }
  }
  if (spec.parity === "stricter-ok" && STRICTNESS[got] > STRICTNESS[want])
    return { outcome: "stricter" };
  return { outcome: "fail" };
};

const fileFor = (
  files: { compiler: Compiler; file: CompiledFile; profile?: string }[],
  compiler: Compiler,
  profile: string,
): CompiledFile | undefined =>
  files.find(
    (f) =>
      f.compiler.id === compiler.id && (compiler.mode === "all-profiles" || f.profile === profile),
  )?.file;

/**
 * Run hand-written and generated cases against every compiled output.
 * Hand cases are compared with their expected decision; generated cases with the reference engine.
 */
export const runParity = async (
  pack: Pack,
  handCases: TestCase[],
  compilers: Compiler[],
  targets: Record<string, TargetSpec> = loadTargets(),
  serverName = pack.id,
): Promise<ParityReport> => {
  const files = compilePack(pack, compilers, targets, { serverName });
  const reports: TargetReport[] = [];
  for (const compiler of compilers) {
    const spec = requireTarget(compiler.id, targets);
    const results: CaseOutcome[] = [];
    const all: [TestCase, "hand" | "generated"][] = [
      ...casesFor(handCases, compiler.id).map((c) => [c, "hand"] as [TestCase, "hand"]),
      ...generatedCases(pack).map((c) => [c, "generated"] as [TestCase, "generated"]),
    ];
    let skippedTarget: string | undefined;
    for (const [c, source] of all) {
      const known = c.tool in actionsOf(pack);
      const base = {
        label: caseLabel(c),
        source,
        profile: c.profile,
        tool: c.tool,
        want: c.expect,
      };
      if (!caseEnforceable(pack, c, compiler.argSupport)) {
        results.push({
          ...base,
          outcome: "skipped",
          note: "target cannot inspect these arguments",
        });
        continue;
      }
      const file = fileFor(files, compiler, c.profile);
      if (!file) throw new Error(`no ${compiler.id} output for profile ${c.profile}`);
      try {
        const got = await compiler.evaluate(file, {
          profile: c.profile,
          tool: c.tool,
          args: c.args,
          serverName,
        });
        results.push({ ...base, got, ...judge(spec, c.expect, got, known) });
      } catch (e) {
        if (e instanceof OpaMissingError) {
          skippedTarget = e.message;
          break;
        }
        throw e;
      }
    }
    if (skippedTarget) {
      reports.push({ target: compiler.id, status: "skipped", reason: skippedTarget, results: [] });
      continue;
    }
    reports.push({
      target: compiler.id,
      status: results.some((r) => r.outcome === "fail") ? "fail" : "pass",
      results,
    });
  }
  return { pack: pack.id, ok: reports.every((r) => r.status !== "fail"), targets: reports };
};

/** A readable summary: one line per target, then every failure and documented limit. */
export const formatParity = (r: ParityReport): string => {
  const lines = [`pack ${r.pack}: ${r.ok ? "PASS" : "FAIL"}`];
  for (const t of r.targets) {
    if (t.status === "skipped") {
      lines.push(`  ${t.target.padEnd(12)} skipped (${t.reason})`);
      continue;
    }
    const count = (o: (x: Outcome) => boolean) => t.results.filter((x) => o(x.outcome)).length;
    lines.push(
      `  ${t.target.padEnd(12)} ${t.status.toUpperCase().padEnd(5)} ${count((o) => o === "equal")} equal, ${count((o) => o === "stricter")} stricter, ${count((o) => o.startsWith("limit:"))} documented limit, ${count((o) => o === "skipped")} skipped, ${count((o) => o === "fail")} failed`,
    );
    for (const x of t.results.filter((y) => y.outcome === "fail")) {
      lines.push(`    FAIL ${x.label}: expected ${x.want}, got ${x.got}`);
    }
  }
  return lines.join("\n");
};
