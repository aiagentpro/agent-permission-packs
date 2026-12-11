// SPDX-License-Identifier: MIT
// SPDX-FileCopyrightText: 2026 The agent-permission-packs Authors

import type { Pack } from "../../../src/core/model.js";
import { actionsOf } from "../../../src/core/model.js";

export interface ReleaseInput {
  tag: string;
  packageVersion: string;
  changelog: string;
  driftReports: string[];
}

/** Tags with a pre-release part (v1.0.0-rc.1) run the whole release as a dry run. */
export const isPrerelease = (tag: string): boolean => /^v\d+\.\d+\.\d+-/.test(tag);

/** Everything that must hold before a tag may publish. */
export const checkRelease = (r: ReleaseInput): string[] => {
  const problems: string[] = [];
  const m = /^v(\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?)$/.exec(r.tag);
  if (!m) return [`tag '${r.tag}' is not vX.Y.Z or vX.Y.Z-pre`];
  const version = m[1] as string;
  const base = version.split("-")[0] as string;
  if (r.packageVersion !== version && !(isPrerelease(r.tag) && r.packageVersion === base)) {
    problems.push(`package.json version ${r.packageVersion} does not match tag ${r.tag}`);
  }
  if (
    !isPrerelease(r.tag) &&
    !new RegExp(`^## \\[${base.replace(/\./g, "\\.")}\\]`, "m").test(r.changelog)
  ) {
    problems.push(`CHANGELOG.md has no '## [${base}]' section`);
  }
  for (const d of r.driftReports)
    problems.push(`drift report ${d} is open: a server no longer lists tools its pack has`);
  return problems;
};

export interface PackChange {
  added: string[];
  verified: string[];
  changed: string[];
}

const signature = (p: Pack) =>
  JSON.stringify(
    Object.entries(actionsOf(p))
      .map(([n, a]) => [n, a.class])
      .sort(),
  );

/** What changed in the pack catalogue between two releases. */
export const packChanges = (before: Map<string, Pack>, after: Map<string, Pack>): PackChange => {
  const out: PackChange = { added: [], verified: [], changed: [] };
  for (const [id, p] of [...after].sort(([a], [b]) => a.localeCompare(b))) {
    const prev = before.get(id);
    if (!prev) out.added.push(id);
    else {
      if (p.status === "verified" && prev.status !== "verified") out.verified.push(id);
      if (signature(prev) !== signature(p)) out.changed.push(id);
    }
  }
  return out;
};

export const releaseNotes = (
  tag: string,
  c: PackChange,
  verifiedTotal: number,
  packTotal: number,
): string => {
  const list = (title: string, ids: string[]) =>
    ids.length ? [`### ${title}`, "", ...ids.map((i) => `- \`${i}\``), ""] : [];
  return [
    `## ${tag}`,
    "",
    `${verifiedTotal} verified packs, ${packTotal} packs in total.`,
    "",
    ...list("Newly verified", c.verified),
    ...list("New packs", c.added),
    ...list("Changed tools or classes", c.changed),
    "Install: `npx agent-permission-packs@latest scan`",
  ].join("\n");
};
