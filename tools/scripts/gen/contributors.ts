// SPDX-License-Identifier: MIT
// SPDX-FileCopyrightText: 2026 The agent-permission-packs Authors

// contributors.json: validation and the leaderboard ranking.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { loadSchema } from "../../../src/core/validate.js";
import type { SiteConfig } from "./config.js";

/** One leaderboard entry. Same shape as Contributor in src/core/verify-gate.ts (Epic 3). */
export interface Contributor {
  handle: string;
  points: number;
  packs_verified: number;
  packs_drafted: number;
  last_contribution: string;
}

export interface RankedContributor extends Contributor {
  rank: number;
}

const schema = loadSchema("contributors.schema.json");

/** Problems with contributors.json content: schema errors, then duplicate handles and impossible dates. */
export const validateContributors = (data: unknown): string[] => {
  if (!schema(data)) {
    return (schema.errors ?? []).map(
      (e) => `${e.instancePath || "(root)"}: ${e.message ?? "invalid"}`,
    );
  }
  const problems: string[] = [];
  const seen = new Set<string>();
  for (const [i, c] of (data as Contributor[]).entries()) {
    const key = c.handle.toLowerCase();
    if (seen.has(key)) problems.push(`/${i}/handle: duplicate handle '${c.handle}'`);
    seen.add(key);
    const d = new Date(`${c.last_contribution}T00:00:00Z`);
    if (Number.isNaN(d.getTime()) || d.toISOString().slice(0, 10) !== c.last_contribution)
      problems.push(`/${i}/last_contribution: '${c.last_contribution}' is not a real date`);
  }
  return problems;
};

export const loadContributors = (root: string): Contributor[] => {
  const path = join(root, ".github", "contributors.json");
  const data: unknown = JSON.parse(readFileSync(path, "utf8"));
  const problems = validateContributors(data);
  if (problems.length) throw new Error(`${path}:\n${problems.join("\n")}`);
  return data as Contributor[];
};

/** The order that decides a tie: points, then verified packs, then drafted packs. */
const score = (c: Contributor): [number, number, number] => [
  c.points,
  c.packs_verified,
  c.packs_drafted,
];

/**
 * Rank by points; ties go to more packs verified, then more packs drafted. Contributors still
 * level on all three share a rank (1, 2, 2, 4) and are listed by handle.
 */
export const rankContributors = (list: Contributor[]): RankedContributor[] => {
  const sorted = [...list].sort((a, b) => {
    const [sa, sb] = [score(a), score(b)];
    for (let i = 0; i < sa.length; i++) {
      const d = (sb[i] as number) - (sa[i] as number);
      if (d !== 0) return d;
    }
    return a.handle.toLowerCase().localeCompare(b.handle.toLowerCase());
  });
  const out: RankedContributor[] = [];
  sorted.forEach((c, i) => {
    const prev = out[i - 1];
    const tied = prev && score(prev).every((v, k) => v === score(c)[k]);
    out.push({ ...c, rank: tied && prev ? prev.rank : i + 1 });
  });
  return out;
};

export const profileUrl = (handle: string): string =>
  `https://github.com/${encodeURIComponent(handle)}`;

/** A GitHub search for the contributor's merged PRs in this repo; no API call needed. */
export const mergedPrsUrl = (handle: string, cfg: SiteConfig): string =>
  `${cfg.repo_url}/pulls?q=${encodeURIComponent(`${cfg.leaderboard.pr_query} author:${handle}`)}`;
