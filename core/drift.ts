// SPDX-License-Identifier: MIT
// SPDX-FileCopyrightText: 2026 The awesome-agent-permissions Authors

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
  const doc = parseDocument(packYaml);
  for (const t of added) {
    const node = doc.createNode({
      class: "destructive",
      notes: `added by drift detection in ${version}; not yet classed`,
      source: "drift",
    });
    node.flow = true;
    doc.setIn(["tools", t], node);
  }
  return doc.toString({ lineWidth: 0 });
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
