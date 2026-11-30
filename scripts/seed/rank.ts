// SPDX-License-Identifier: MIT
// SPDX-FileCopyrightText: 2026 The agent-permission-packs Authors

import { existsSync, readFileSync } from "node:fs";
import type { SeedConfig } from "./http.js";
import type { Candidate } from "./sources.js";

export interface Ranked extends Candidate {
  rank: number;
  /** npm's deprecation notice, for archived or unmaintained servers. */
  deprecated?: string;
  score: number;
  signals: {
    npm_downloads: number;
    github_stars: number;
    installs?: number;
    in_directory: boolean;
  };
}

/** Merge entries that are the same server (same repository, or same package). */
export const dedupe = (cands: Candidate[]): Candidate[] => {
  const byKey = new Map<string, Candidate>();
  const keyOf = (c: Candidate) =>
    c.repo ??
    (c.npm
      ? `npm:${c.npm}`
      : c.pypi
        ? `pypi:${c.pypi}`
        : c.oci
          ? `oci:${c.oci}`
          : `name:${c.name}`);
  for (const c of cands) {
    const k = keyOf(c);
    const prev = byKey.get(k);
    if (!prev) {
      byKey.set(k, { ...c, remotes: [...c.remotes] });
      continue;
    }
    prev.npm ??= c.npm;
    prev.pypi ??= c.pypi;
    prev.oci ??= c.oci;
    prev.title ??= c.title;
    prev.remotes = [...new Set([...prev.remotes, ...c.remotes])];
  }
  return [...byKey.values()];
};

const lg = (n: number) => Math.log10(1 + Math.max(0, n));

export const score = (
  c: SeedConfig,
  s: { npm_downloads: number; github_stars: number; installs?: number; in_directory: boolean },
): number =>
  Number(
    (
      c.weights.npm_downloads * lg(s.npm_downloads) +
      c.weights.github_stars * lg(s.github_stars) +
      c.weights.installs * lg(s.installs ?? 0) +
      (s.in_directory ? c.weights.in_directory : 0)
    ).toFixed(4),
  );

/** Rank by score, then by name for a stable order. */
export const rank = (
  c: SeedConfig,
  cands: Candidate[],
  signals: (cand: Candidate) => Ranked["signals"],
): Ranked[] =>
  cands
    .map((cand) => {
      const s = signals(cand);
      return { ...cand, rank: 0, score: score(c, s), signals: s };
    })
    .sort((a, b) => b.score - a.score || a.name.localeCompare(b.name))
    .map((r, i) => ({ ...r, rank: i + 1 }));

/** Top candidates by install share split into owner-verified and author-verified tiers. */
export const SHORTLIST_NOTE =
  "# Owner-verified packs (stories 3.6 to 3.8) and author-verified invitations (story 3.11), by install share.\n# Servers whose sandboxed draft needs a login go to the author tier (shortlist.owner_skips_draft_failures).";

/** The bulk drafter's state, when a draft run has happened (config bulk_draft.state_file). */
export const loadDraftState = (
  c: SeedConfig,
): { done: Record<string, { ok: boolean; reason?: string }> } | undefined => {
  const f = (c as SeedConfig & { bulk_draft?: { state_file: string } }).bulk_draft?.state_file;
  return f && existsSync(f) ? JSON.parse(readFileSync(f, "utf8")) : undefined;
};

export const shortlist = (
  c: SeedConfig,
  ranked: Pick<Ranked, "name" | "rank" | "deprecated" | "signals">[],
  drafts?: { done: Record<string, { ok: boolean; reason?: string }> },
) => {
  const excluded = c.shortlist.exclude ?? {};
  const eligible = ranked.filter(
    (r) => !(c.shortlist.skip_deprecated && r.deprecated) && !(r.name in excluded),
  );
  const byInstalls = [...eligible].sort(
    (a, b) => (b.signals.installs ?? -1) - (a.signals.installs ?? -1) || a.rank - b.rank,
  );
  // The owner verifies against a sandboxed tool list, so servers whose draft failed for one of these
  // reasons (a login, say) go to the author tier instead: their maintainers can list the tools.
  const skip = new Set(c.shortlist.owner_skips_draft_failures ?? []);
  const ownerCan = (name: string) => {
    const d = drafts?.done[name];
    return !(d && !d.ok && skip.has(d.reason ?? ""));
  };
  const owner = byInstalls.filter((r) => ownerCan(r.name)).slice(0, c.shortlist.owner_verified);
  const taken = new Set(owner.map((r) => r.name));
  const author = byInstalls.filter((r) => !taken.has(r.name)).slice(0, c.shortlist.author_verified);
  return {
    owner_verified: owner.map((r) => r.name),
    author_verified: author.map((r) => r.name),
  };
};

/**
 * The version the drafter installs: the latest on the package registry it installs from (npm first,
 * then PyPI), because the MCP Registry's version often names a release the package never published.
 */
export const installVersion = (
  c: Candidate,
  npmLatest: Map<string, string>,
  pypiLatest: Map<string, string>,
): string | undefined =>
  (c.npm ? npmLatest.get(c.npm) : undefined) ??
  (c.pypi && !c.npm ? pypiLatest.get(c.pypi) : undefined) ??
  c.version;
