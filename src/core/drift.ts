// SPDX-License-Identifier: MIT
// SPDX-FileCopyrightText: 2026 The agent-permission-packs Authors

import { readFileSync, writeFileSync } from "node:fs";
import semver from "semver";
import { parseDocument } from "yaml";
import { type Pack, actionsOf } from "./model.js";

export interface DriftResult {
  pack: string;
  version: string;
  added: string[];
  removed: string[];
}

/** Compare the tools a server lists now with the tools in its pack. */
export const diffTools = (pack: Pack, version: string, listed: string[]): DriftResult => {
  const actions = actionsOf(pack);
  const known = new Set(Object.keys(actions));
  const now = new Set(listed);
  return {
    pack: pack.id,
    version,
    added: [...now].filter((t) => !known.has(t)).sort(),
    // Tools tagged optional exist only in some server modes, so their absence is not drift.
    removed: [...known]
      .filter((t) => !now.has(t) && !actions[t]?.tags?.includes("optional"))
      .sort(),
  };
};

/**
 * Add new tools to pack.yaml as destructive (source: drift), keeping comments and layout.
 * Until a person classes them, every compiled output treats them as destructive.
 */
export const addDriftTools = (packYaml: string, added: string[], version: string): string => {
  if (!added.length) return packYaml;
  // The new lines are inserted as text, so every line drift does not add stays exactly as written
  // (re-serializing with the yaml library would re-pad [ ] and { } across the whole file).
  const lines = packYaml.split("\n");
  const start = lines.findIndex((l) => /^tools:\s*(#.*)?$/.test(l));
  if (start < 0) throw new Error("pack.yaml has no tools: block");
  let end = start;
  for (let i = start + 1; i < lines.length && /^\s/.test(lines[i] as string); i++) {
    if ((lines[i] as string).trim()) end = i;
  }
  const notes = JSON.stringify(`added by drift detection in ${version}; not yet classed`);
  const key = (t: string) => (/^[A-Za-z0-9_][A-Za-z0-9_.-]*$/.test(t) ? t : JSON.stringify(t));
  const add = added.map(
    (t) => `  ${key(t)}: { class: destructive, notes: ${notes}, source: drift }`,
  );
  lines.splice(end + 1, 0, ...add);
  const out = lines.join("\n");
  // The result must still parse; a malformed insert would otherwise reach a PR.
  const doc = parseDocument(out);
  if (doc.errors.length) throw new Error(`drift produced invalid YAML: ${doc.errors[0]?.message}`);
  return out;
};

export const applyDrift = (packFile: string, r: DriftResult): void => {
  writeFileSync(packFile, addDriftTools(readFileSync(packFile, "utf8"), r.added, r.version));
};

/** Tools still waiting for a person to class them after drift added them. */
export const pendingDrift = (pack: Pack): string[] =>
  Object.entries(actionsOf(pack))
    .filter(([, a]) => a.source === "drift")
    .map(([n]) => n)
    .sort();

/** Plain release tags only (X.Y.Z with an optional v); digests, branches and pre-releases are ignored. */
export const releaseTags = (tags: string[]): Map<string, string> =>
  new Map(tags.filter((t) => /^v?\d+\.\d+\.\d+$/.test(t)).map((t) => [t.replace(/^v/, ""), t]));

/** The newest release tag inside a semver range, returned as the original tag. */
export const newestInRange = (tags: string[], range: string): string | undefined => {
  const byVersion = releaseTags(tags);
  const best = semver.maxSatisfying([...byVersion.keys()], range);
  return best ? byVersion.get(best) : undefined;
};

export const issueTitle = (id: string): string => `Drift: ${id} tool list changed`;

export const issueBody = (r: DriftResult): string =>
  [
    `The newest server version in this pack's range (${r.version}) lists different tools from \`packs/mcp/${r.pack}/pack.yaml\`.`,
    "",
    ...(r.added.length
      ? [
          "**New tools** (added as `destructive` until classed, so every profile blocks or asks for them):",
          ...r.added.map((t) => `- \`${t}\``),
          "",
        ]
      : []),
    ...(r.removed.length
      ? [
          "**Removed or renamed tools** (the pack fails CI and blocks the next release until fixed):",
          ...r.removed.map((t) => `- \`${t}\``),
          "",
        ]
      : []),
    "To fix: class each new tool (set `source: human`), remove tools that no longer exist, and update the tests.",
  ].join("\n");
