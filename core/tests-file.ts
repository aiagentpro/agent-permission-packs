// SPDX-License-Identifier: MIT
// SPDX-FileCopyrightText: 2026 The awesome-agent-permissions Authors

import { readFileSync } from "node:fs";
import { parse as parseYaml } from "yaml";
import { type ArgSupport, decide } from "./decide.js";
import {
  type Decision,
  type Pack,
  type ProfileName,
  RISK_CLASSES,
  type RiskClass,
  actionsOf,
} from "./model.js";
import { type Issue, friendlyErrors, loadSchema } from "./validate.js";

export interface TestCase {
  name?: string;
  profile: ProfileName;
  tool: string;
  args?: Record<string, string>;
  expect: Decision;
  targets?: string[];
}

const testsSchema = loadSchema("tests.schema.json");

export const validateTests = (
  file: string,
  data: unknown,
): { cases?: TestCase[]; issues: Issue[] } => {
  if (!testsSchema(data)) return { issues: friendlyErrors(file, testsSchema.errors ?? []) };
  return { cases: (data as { cases: TestCase[] }).cases, issues: [] };
};

export const loadTestsFile = (file: string): { cases?: TestCase[]; issues: Issue[] } => {
  let data: unknown;
  try {
    data = parseYaml(readFileSync(file, "utf8"));
  } catch (err) {
    return { issues: [{ file, path: "", message: `cannot read YAML: ${(err as Error).message}` }] };
  }
  return validateTests(file, data);
};

export const caseLabel = (c: TestCase): string =>
  c.name ?? `${c.profile} ${c.expect}s ${c.tool}${c.args ? ` ${JSON.stringify(c.args)}` : ""}`;

/** Cases that only make sense for a target: those without a targets filter, or that list it. */
export const casesFor = (cases: TestCase[], target: string): TestCase[] =>
  cases.filter((c) => !c.targets || c.targets.includes(target));

export interface CaseResult {
  case: TestCase;
  got: Decision;
  ok: boolean;
  reason: string;
}

/** Check hand-written cases against the reference engine itself. */
export const checkCasesAgainstReference = (
  pack: Pack,
  cases: TestCase[],
  argSupport: ArgSupport = "regex",
): CaseResult[] =>
  cases.map((c) => {
    const v = decide(pack, c.profile, c.tool, { args: c.args, argSupport });
    return { case: c, got: v.decision, ok: v.decision === c.expect, reason: v.reason };
  });

export interface Coverage {
  present: RiskClass[];
  covered: RiskClass[];
  missing: RiskClass[];
}

/** Which classes in the pack have at least one hand-written case. Used by the verification gate. */
export const classCoverage = (pack: Pack, cases: TestCase[]): Coverage => {
  const actions = actionsOf(pack);
  const present = RISK_CLASSES.filter((c) => Object.values(actions).some((a) => a.class === c));
  const coveredSet = new Set(
    cases.map((c) => actions[c.tool]?.class).filter((c): c is RiskClass => !!c),
  );
  const covered = present.filter((c) => coveredSet.has(c));
  return { present, covered, missing: present.filter((c) => !coveredSet.has(c)) };
};

/** Cases referencing tools that are not in the pack (other than deliberate unknown-tool cases). */
export const unknownToolCases = (pack: Pack, cases: TestCase[]): TestCase[] =>
  cases.filter((c) => !(c.tool in actionsOf(pack)) && !c.tool.startsWith("__unknown"));
