// SPDX-License-Identifier: MIT
// SPDX-FileCopyrightText: 2026 The awesome-agent-permissions Authors

/**
 * The settings-file merge engine. Two steps, so `add` can show a diff and ask first:
 *
 *   const plan = planMerge({ target, file, serverName, tools, snippet, known });
 *   print(planDiff(plan)); print(plan.conflicts);
 *   if (confirmed) applyMerge(plan);
 *
 * planMerge reads the file but never writes. applyMerge writes atomically, keeps
 * `<file>.bak`, and refuses if the file changed after the plan was made.
 */
import { type Dialect, dialectFor, tablePath } from "./dialects.js";
import { colorDiff, unifiedDiff } from "./diff.js";
import {
  type Doc,
  MergeError,
  getAt,
  isObject,
  listsOf,
  parseDoc,
  parseToml,
  sameValue,
  setAt,
  tableOf,
} from "./doc.js";
import { atomicWrite, readIfExists } from "./fs.js";
import { editJson, newJsonText } from "./json.js";
import { type Conflict, type Lists, type RuleChange, listChanged, planRules } from "./rules.js";
import { appendSection, patchToml, tomlSection } from "./toml.js";

export { MergeError } from "./doc.js";
export type { Conflict, ConflictKind, RuleChange } from "./rules.js";
export { colorDiff, unifiedDiff } from "./diff.js";

export interface MergeRequest {
  /** Target id from config/merge.yaml: claude-code, cursor-cli, cursor-ide or codex. */
  target: string;
  /** Absolute path of the settings file. It may not exist yet. */
  file: string;
  /** How the file is named in messages and the diff (for example ~/.claude/settings.json). */
  label?: string;
  /** The server name the user's agent config uses (the --as alias). */
  serverName: string;
  /** Every tool of the pack. Rules naming this server and one of these tools are owned. */
  tools: string[];
  /** The compiled file for the chosen profile. */
  snippet: string;
  /** The compiled files for every profile, to tell rules from an earlier run from the user's own. */
  known?: string[];
  onConflict?: "keep" | "replace";
}

export interface MergePlan {
  target: string;
  file: string;
  label: string;
  before: string | undefined;
  after: string;
  created: boolean;
  changed: boolean;
  added: RuleChange[];
  removed: RuleChange[];
  conflicts: Conflict[];
}

const snippetLists = (
  d: Dialect,
  snippet: string,
  server: string,
): { lists: Lists; table: Doc } => {
  const doc = parseDoc(d, snippet, "compiled snippet");
  const table = tableOf(d, doc, server, "compiled snippet");
  if (!table) throw new Error(`compiled snippet has no [${tablePath(d, server).join(".")}] table`);
  return { lists: listsOf(d, table, "compiled snippet"), table };
};

const dangerous = (d: Dialect, doc: Doc): Conflict[] =>
  d.dangerous
    .filter((x) => sameValue(getAt(doc, x.path), x.equals))
    .map((x) => ({ kind: "dangerous-mode" as const, message: x.message }));

/** Plan the TOML-only parts: owned scalar keys and per-tool entries. */
const planTomlValues = (
  d: Dialect,
  req: MergeRequest,
  table: Doc | undefined,
  snippetTable: Doc,
  knownTables: Doc[],
  conflicts: Conflict[],
): Record<string, unknown> => {
  const out: Record<string, unknown> = {};
  const onConflict = req.onConflict ?? "keep";
  for (const key of d.scalars) {
    const current = table?.[key];
    let next = snippetTable[key];
    if (
      current !== undefined &&
      !sameValue(current, next) &&
      req.known &&
      !knownTables.some((k) => sameValue(k[key], current))
    ) {
      conflicts.push({
        kind: "custom-value",
        message: `${key} is set to a value no profile of this pack uses`,
      });
      if (onConflict === "keep") next = current;
    }
    out[key] = next;
  }
  if (d.perToolTable) {
    const key = d.perToolTable;
    const current = isObject(table?.[key]) ? (table?.[key] as Doc) : {};
    const wanted = isObject(snippetTable[key]) ? (snippetTable[key] as Doc) : {};
    for (const t of Object.keys(wanted))
      if (!req.tools.includes(t))
        throw new Error(`compiled ${key}.${t} is not a tool of this pack`);
    const merged: Doc = {};
    for (const [t, v] of Object.entries(current)) if (!req.tools.includes(t)) merged[t] = v;
    Object.assign(merged, wanted);
    out[key] = Object.keys(merged).length ? merged : undefined;
  }
  return out;
};

/** Work out the new file content. Reads the file, never writes it. */
export const planMerge = (req: MergeRequest, dialect?: Dialect): MergePlan => {
  const d = dialect ?? dialectFor(req.target);
  const label = req.label ?? req.file;
  const before = readIfExists(req.file);
  const text = before ?? "";
  const doc = parseDoc(d, text, label);
  const table = tableOf(d, doc, req.serverName, label);
  const existing = listsOf(d, table, label);
  const wanted = snippetLists(d, req.snippet, req.serverName);
  const knownParsed = (req.known ?? []).map((k) => snippetLists(d, k, req.serverName));

  const rules = planRules(d, req.serverName, req.tools, existing, wanted.lists, {
    known: req.known ? knownParsed.map((k) => k.lists) : undefined,
    onConflict: req.onConflict,
  });
  const conflicts = [...rules.conflicts, ...dangerous(d, doc)];

  // The object the new file must parse to: the old one with only the owned parts changed.
  const expected = parseDoc(d, text, label);
  const base = d.format === "json" ? [] : tablePath(d, req.serverName);
  for (const l of rules.lists) if (listChanged(l)) setAt(expected, [...base, ...l.path], l.after);
  let tomlValues: Record<string, unknown> = {};
  if (d.format === "toml") {
    tomlValues = planTomlValues(
      d,
      req,
      table,
      wanted.table,
      knownParsed.map((k) => k.table),
      conflicts,
    );
    for (const [k, v] of Object.entries(tomlValues)) {
      if (v === undefined && getAt(expected, [...base, k]) === undefined) continue;
      setAt(expected, [...base, k], v);
    }
  }

  let after: string;
  const unchanged = sameValue(expected, doc);
  if (unchanged) {
    after = text;
  } else if (d.format === "json") {
    after = text.trim() === "" ? newJsonText(expected) : editJson(text, rules.lists);
  } else if (table === undefined) {
    after = appendSection(text, tomlSection(base, getAt(expected, base) as Doc));
  } else {
    const now = getAt(expected, base) as Doc;
    const changedKeys = [...new Set([...Object.keys(table), ...Object.keys(now)])].filter(
      (k) => !sameValue(table[k], now[k]),
    );
    after = patchToml(text, expected, base, changedKeys);
  }

  // Safety net: the edited text must parse to exactly the expected object.
  const reparsed = d.format === "json" ? parseDoc(d, after, label) : parseToml(after, label);
  if (!sameValue(reparsed, expected))
    throw new Error(`internal: merging into ${label} would change more than the owned rules`);

  return {
    target: d.id,
    file: req.file,
    label,
    before,
    after,
    created: before === undefined && !unchanged,
    changed: !unchanged,
    added: rules.added,
    removed: rules.removed,
    conflicts,
  };
};

/** The unified diff a plan would apply, optionally coloured for a terminal. */
export const planDiff = (plan: MergePlan, color = false): string => {
  const diff = unifiedDiff(plan.label, plan.before, plan.after);
  return color ? colorDiff(diff) : diff;
};

/**
 * Write a plan: atomic, with `<file>.bak` of the previous content, creating the folder if needed.
 * Refuses when the file changed since planMerge read it.
 */
export const applyMerge = (
  plan: MergePlan,
  opts: { backup?: boolean } = {},
): { written: boolean; backup?: string } => {
  if (readIfExists(plan.file) !== plan.before)
    throw new MergeError(`${plan.label} changed after the diff was made; run the command again`);
  if (!plan.changed) return { written: false };
  return { written: true, ...atomicWrite(plan.file, plan.after, { backup: opts.backup ?? true }) };
};
