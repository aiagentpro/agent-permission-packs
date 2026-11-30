// SPDX-License-Identifier: MIT
// SPDX-FileCopyrightText: 2026 The awesome-agent-permissions Authors

// Format-independent planning: which rules to keep, remove and add in each list.
import { globMatch } from "../../core/decide.js";
import { type Dialect, ruleFor } from "./dialects.js";

export type ConflictKind =
  | "user-rule"
  | "server-wide"
  | "wildcard"
  | "unknown-tool"
  | "allowlist"
  | "custom-value"
  | "dangerous-mode";

export interface Conflict {
  kind: ConflictKind;
  message: string;
  list?: string;
  rule?: string;
}

export interface RuleChange {
  list: string;
  rule: string;
}

export interface ListPlan {
  name: string;
  path: string[];
  before: string[] | undefined;
  /** For each entry of before: whether it stays. */
  keep: boolean[];
  append: string[];
  /** The resulting list; undefined means the key is absent. */
  after: string[] | undefined;
}

export interface RulesPlan {
  lists: ListPlan[];
  added: RuleChange[];
  removed: RuleChange[];
  conflicts: Conflict[];
}

export type Lists = Record<string, string[] | undefined>;

export interface PlanOptions {
  /** Lists from every profile's compiled snippet: rules found there count as ours from an earlier run. */
  known?: Lists[];
  /** keep (default): leave a conflicting user rule in place and report it. replace: remove it. */
  onConflict?: "keep" | "replace";
}

const escapeRe = (s: string): string => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/** Map from each owned rule to its tool: rules that name this server and one of the pack's tools. */
export const ownedRules = (d: Dialect, server: string, tools: string[]): Map<string, string> =>
  new Map(tools.map((t) => [ruleFor(d, server, t), t]));

/** The tool a rule names for this server, if it has the dialect's rule shape. */
const toolOfRule = (d: Dialect, server: string, rule: string): string | undefined => {
  const re = new RegExp(
    `^${escapeRe(d.rule).replace(escapeRe("{server}"), escapeRe(server)).replace(escapeRe("{tool}"), "(.+)")}$`,
  );
  return re.exec(rule)?.[1];
};

const effectVerb = { allow: "allows", ask: "asks for", deny: "denies" } as const;

export const planRules = (
  d: Dialect,
  server: string,
  tools: string[],
  existing: Lists,
  desired: Lists,
  opts: PlanOptions = {},
): RulesPlan => {
  const owned = ownedRules(d, server, tools);
  const plan: RulesPlan = { lists: [], added: [], removed: [], conflicts: [] };
  const serverWide = new Set(d.serverWide.map((r) => r.replaceAll("{server}", server)));

  const wantedIn = new Map<string, string[]>();
  for (const [list, rules] of Object.entries(desired)) {
    for (const r of rules ?? []) {
      const tool = owned.get(r);
      if (tool === undefined)
        throw new Error(
          `compiled rule '${r}' does not name server '${server}' and a tool of this pack`,
        );
      wantedIn.set(tool, [...(wantedIn.get(tool) ?? []), list]);
    }
  }

  for (const [name, spec] of Object.entries(d.lists)) {
    const before = existing[name];
    const want = desired[name] ?? [];
    const wantSet = new Set(want);
    const seen = new Set<string>();
    let removedAny = false;

    const keep = (before ?? []).map((r) => {
      const tool = owned.get(r);
      if (tool === undefined) {
        // Not ours: never touched, but reported when it undercuts the profile.
        if (serverWide.has(r)) {
          plan.conflicts.push({
            kind: "server-wide",
            list: name,
            rule: r,
            message: `'${r}' in ${name} ${effectVerb[spec.effect]} every tool of '${server}', which overrides the profile`,
          });
        } else if (d.wildcard && r.includes(d.wildcard)) {
          const hits = tools.filter((t) => globMatch(r, ruleFor(d, server, t)));
          if (hits.length)
            plan.conflicts.push({
              kind: "wildcard",
              list: name,
              rule: r,
              message: `'${r}' in ${name} ${effectVerb[spec.effect]} ${hits.length} tool(s) of this pack (for example '${hits[0]}'), which can override the profile`,
            });
        } else if (spec.effect === "allow") {
          const tool = toolOfRule(d, server, r);
          if (tool !== undefined)
            plan.conflicts.push({
              kind: "unknown-tool",
              list: name,
              rule: r,
              message: `'${r}' in ${name} allows '${tool}', which this pack does not know (unknown tools are treated as destructive)`,
            });
        }
        return true;
      }
      if (wantSet.has(r) && !seen.has(r)) {
        seen.add(r);
        return true;
      }
      if (!wantSet.has(r) && opts.known && !opts.known.some((k) => k[name]?.includes(r))) {
        const where = wantedIn.get(tool);
        plan.conflicts.push({
          kind: "user-rule",
          list: name,
          rule: r,
          message: `'${r}' is in ${name}, but no profile of this pack puts '${tool}' there; the chosen profile puts it in ${where?.join(" and ") ?? "no list"}`,
        });
        if ((opts.onConflict ?? "keep") === "keep") return true;
      }
      if (!wantSet.has(r)) plan.removed.push({ list: name, rule: r });
      removedAny = true;
      return false;
    });

    const append = want.filter((r, i) => !seen.has(r) && want.indexOf(r) === i);
    for (const r of append) plan.added.push({ list: name, rule: r });
    const next = [...(before ?? []).filter((_, i) => keep[i]), ...append];
    const after =
      before === undefined
        ? append.length
          ? append
          : undefined
        : next.length === 0 && removedAny && !want.length
          ? undefined
          : next;

    if (spec.allowlist && !want.length && after?.length) {
      plan.conflicts.push({
        kind: "allowlist",
        list: name,
        message: `${name} still lists tools outside this pack, so it acts as an allowlist and disables this pack's tools that are not in it`,
      });
    }
    plan.lists.push({ name, path: spec.path, before, keep, append, after });
  }
  return plan;
};

export const listChanged = (l: ListPlan): boolean =>
  l.append.length > 0 ||
  l.keep.includes(false) ||
  (l.before !== undefined) !== (l.after !== undefined);
