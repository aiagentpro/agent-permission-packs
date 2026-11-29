// SPDX-License-Identifier: MIT
// SPDX-FileCopyrightText: 2026 The awesome-agent-permissions Authors

import {
  type ArgRule,
  type Decision,
  type Pack,
  type ProfileName,
  type RiskClass,
  actionsOf,
  constraintArgs,
  stricter,
} from "./model.js";
import { decisionTable } from "./profiles.js";

/**
 * How much of a tool call's arguments a target can inspect.
 * none: agent settings files; glob: Cedar (wildcards only); regex: OPA.
 */
export type ArgSupport = "none" | "glob" | "regex";

export interface DecideOptions {
  args?: Record<string, string>;
  argSupport?: ArgSupport;
}

export interface Verdict {
  decision: Decision;
  class: RiskClass;
  known: boolean;
  reason: string;
}

/** Glob match where `*` is the only wildcard, as in Cedar's `like`. */
export const globMatch = (pattern: string, value: string): boolean => {
  const re = pattern
    .split("*")
    .map((part) => part.replace(/[.+?^${}()|[\]\\]/g, "\\$&"))
    .join(".*");
  return new RegExp(`^${re}$`).test(value);
};

/** True when the value satisfies every rule the target can enforce. */
export const ruleHolds = (
  rule: ArgRule,
  value: string | undefined,
  support: ArgSupport,
): boolean => {
  // A constrained argument that is missing cannot be shown safe (for example, no branch means the default branch).
  if (value === undefined) return false;
  if (rule.in && !rule.in.some((p) => globMatch(p, value))) return false;
  if (rule.not_in?.some((p) => globMatch(p, value))) return false;
  if (rule.matches !== undefined && support === "regex" && !new RegExp(rule.matches).test(value))
    return false;
  return true;
};

/** Whether a target with this support can enforce at least part of a rule. */
export const enforceable = (rule: ArgRule, support: ArgSupport): boolean =>
  support !== "none" &&
  (rule.in !== undefined ||
    rule.not_in !== undefined ||
    (support === "regex" && rule.matches !== undefined));

/**
 * The reference decision: what every compiled output must agree with.
 * Unknown tools are decided as destructive, so a tool a server adds later is never trusted by default.
 */
export const decide = (
  pack: Pack,
  profile: ProfileName,
  tool: string,
  opts: DecideOptions = {},
): Verdict => {
  const support = opts.argSupport ?? "none";
  const action = actionsOf(pack)[tool];
  const cls: RiskClass = action?.class ?? "destructive";
  const known = action !== undefined;
  const base = decisionTable(pack, profile)[cls];
  let reason = known
    ? `${cls} is ${base} in ${profile}`
    : `unknown tool, treated as destructive (${base} in ${profile})`;
  let decision = base;

  const constraint = pack.constraints?.[tool];
  if (constraint && support !== "none" && opts.args && base !== "deny") {
    for (const [arg, rule] of constraintArgs(constraint)) {
      if (!enforceable(rule, support)) continue;
      if (!ruleHolds(rule, opts.args[arg], support)) {
        decision = stricter(decision, "deny");
        reason = `constraint on '${arg}' not met`;
        break;
      }
    }
  }
  return { decision, class: cls, known, reason };
};
