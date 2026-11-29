// SPDX-License-Identifier: MIT
// SPDX-FileCopyrightText: 2026 The awesome-agent-permissions Authors

// Which profile, if any, a settings file currently applies for one server.
import type { Dialect } from "./dialects.js";
import { type Doc, isObject, listsOf, parseDoc, sameValue, tableOf } from "./doc.js";
import { ownedRules } from "./rules.js";

/** The owned parts of a file for one server: owned rules per list, and owned TOML values. */
export interface OwnedState {
  lists: Record<string, string[]>;
  values: Record<string, unknown>;
}

/** Compiled rules for one profile, as the compiler writes them. */
export interface CompiledProfile {
  profile: string;
  snippet: string;
}

export type RuleState =
  | { state: "no-rules" }
  | { state: "profile"; profile: string }
  | { state: "custom" }
  /** The file has rules, but no compiled profiles were available to compare against. */
  | { state: "unknown" };

const fromTable = (
  d: Dialect,
  table: Doc | undefined,
  server: string,
  tools: string[],
  label: string,
  into: OwnedState,
): void => {
  if (!table) return;
  const owned = ownedRules(d, server, tools);
  for (const [name, rules] of Object.entries(listsOf(d, table, label))) {
    const mine = (rules ?? []).filter((r) => owned.has(r));
    if (mine.length) into.lists[name] = [...new Set([...(into.lists[name] ?? []), ...mine])].sort();
  }
  if (d.format !== "toml") return;
  for (const key of d.scalars) if (table[key] !== undefined) into.values[key] = table[key];
  if (d.perToolTable && isObject(table[d.perToolTable])) {
    const entries = Object.entries(table[d.perToolTable] as Doc)
      .filter(([t]) => tools.includes(t))
      .sort(([a], [b]) => a.localeCompare(b));
    if (entries.length)
      into.values[d.perToolTable] = {
        ...((into.values[d.perToolTable] as Doc) ?? {}),
        ...Object.fromEntries(entries),
      };
  }
};

/** Owned state across several files of one target (for example project and user settings). */
export const ownedState = (
  d: Dialect,
  files: { text: string; label: string }[],
  server: string,
  tools: string[],
): OwnedState => {
  const state: OwnedState = { lists: {}, values: {} };
  for (const f of files) {
    const doc = parseDoc(d, f.text, f.label);
    fromTable(d, tableOf(d, doc, server, f.label), server, tools, f.label, state);
  }
  return state;
};

export const isEmptyState = (s: OwnedState): boolean =>
  Object.keys(s.lists).length === 0 && Object.keys(s.values).length === 0;

/**
 * Compare a file's owned rules with each profile's compiled rules. The profiles come from
 * the caller, so this works with any compiler (or hand-written rules in tests).
 */
export const detectProfile = (
  d: Dialect,
  files: { text: string; label: string }[],
  server: string,
  tools: string[],
  profiles?: CompiledProfile[],
): RuleState => {
  const current = ownedState(d, files, server, tools);
  if (isEmptyState(current)) return { state: "no-rules" };
  if (!profiles?.length) return { state: "unknown" };
  for (const p of profiles) {
    const want = ownedState(d, [{ text: p.snippet, label: "compiled snippet" }], server, tools);
    if (sameValue(want, current)) return { state: "profile", profile: p.profile };
  }
  return { state: "custom" };
};
