// SPDX-License-Identifier: MIT
// SPDX-FileCopyrightText: 2026 The agent-permission-packs Authors

import { type Pack, actionsOf } from "./model.js";
import { type TestCase, classCoverage } from "./tests-file.js";

export interface Reviewers {
  maintainers: string[];
  reviewers: string[];
  /**
   * The project has one maintainer, who cannot approve their own PR on GitHub. Their own
   * verification PRs then need no approval; this stops applying as soon as anyone else is listed.
   */
  sole_maintainer?: boolean;
}

export interface GateInput {
  before?: Pack;
  after: Pack;
  /** Hand-written cases in the PR's tests.yaml (generated cases do not count). */
  cases: TestCase[];
  prAuthor: string;
  /** GitHub handles that approved the PR's latest commit. */
  approvals: string[];
  /** The pack's behaviour.yaml results, per tool, when it has one. */
  evidence?: Record<string, { class: string; result: string }>;
  reviewers: Reviewers;
}

export interface GateResult {
  applies: boolean;
  ok: boolean;
  problems: string[];
}

const lower = (xs: string[]) => xs.map((x) => x.toLowerCase());

/** Every tool marked source: tested needs a confirmed behaviour test for the same class. */
const evidenceProblems = (g: GateInput): string[] => {
  const tested = Object.entries(actionsOf(g.after)).filter(([, a]) => a.source === "tested");
  if (!tested.length) return [];
  if (!g.evidence)
    return [
      "tools marked source: tested need the pack's behaviour.yaml (tools/scripts/behaviour/run.ts)",
    ];
  return tested
    .filter(([n, a]) => {
      const e = g.evidence?.[n];
      return !e || e.result !== "confirmed" || e.class !== a.class;
    })
    .map(([n, a]) => `${n}: no confirmed behaviour test for class ${a.class} in behaviour.yaml`);
};

/**
 * The rule for moving a pack to verified: a hand-written test for every class present; every tool
 * confirmed by a person (source: human, with the PR author in verified_by) or by a behaviour test
 * (source: tested, with a confirmed result for the same class in behaviour.yaml); and at least one
 * approval from reviewers.yaml (two when the author maintains the server).
 */
export const verifyGate = (g: GateInput): GateResult => {
  const becomesVerified = g.after.status === "verified" && g.before?.status !== "verified";
  const becomesChecked =
    g.after.status === "checked" &&
    g.before?.status !== "checked" &&
    g.before?.status !== "verified";
  if (becomesChecked) return checkGate(g);
  if (!becomesVerified) return { applies: false, ok: true, problems: [] };
  const problems: string[] = [];

  const cov = classCoverage(
    g.after,
    g.cases.filter((c) => c.tool !== "__unknown_tool__"),
  );
  if (cov.missing.length)
    problems.push(`add a hand-written test case for each class: missing ${cov.missing.join(", ")}`);

  const actions = Object.entries(actionsOf(g.after));
  const unreviewed = actions
    .filter(([, a]) => a.source !== undefined && a.source !== "human" && a.source !== "tested")
    .map(([n, a]) => `${n} (${a.source})`);
  if (unreviewed.length) {
    problems.push(
      `every tool must be confirmed by a person (source: human) or a behaviour test (source: tested): ${unreviewed.length} tool(s): ${unreviewed.slice(0, 10).join(", ")}${unreviewed.length > 10 ? ", ..." : ""}`,
    );
  }

  problems.push(...evidenceProblems(g));

  const byPerson = actions.some(([, a]) => a.source === "human" || a.source === undefined);
  if (byPerson && !lower(g.after.verified_by ?? []).includes(g.prAuthor.toLowerCase())) {
    problems.push(`add the PR author (${g.prAuthor}) to verified_by`);
  }

  const trusted = new Set(lower([...g.reviewers.maintainers, ...g.reviewers.reviewers]));
  const independent = [...new Set(lower(g.approvals))].filter(
    (a) => a !== g.prAuthor.toLowerCase() && trusted.has(a),
  );
  const author = g.prAuthor.toLowerCase();
  const soleMaintainer =
    g.reviewers.sole_maintainer === true &&
    !g.after.verified_by_author &&
    [...trusted].every((t) => t === author) &&
    lower(g.reviewers.maintainers).includes(author);
  const needed = soleMaintainer ? 0 : g.after.verified_by_author ? 2 : 1;
  if (independent.length < needed) {
    problems.push(
      g.after.verified_by_author
        ? `a server author's own verification needs ${needed} approvals from reviewers.yaml (has ${independent.length})`
        : `needs an approval from a maintainer or reviewer in reviewers.yaml (has ${independent.length})`,
    );
  }
  return { applies: true, ok: problems.length === 0, problems };
};

/**
 * The rule for moving a pack from draft to checked (AI-checked against the server's source, not yet
 * confirmed by a person): a hand-written test for every class present and every tool checked
 * (source assisted or human, or tested with a confirmed behaviour test for its class, for a pack
 * whose keyless tools were behaviour-tested before it was checked). No approval beyond the usual merge review: checked makes no claim
 * that a person confirmed the classes.
 */
const checkGate = (g: GateInput): GateResult => {
  const problems: string[] = [];
  const cov = classCoverage(
    g.after,
    g.cases.filter((c) => c.tool !== "__unknown_tool__"),
  );
  if (cov.missing.length)
    problems.push(`add a hand-written test case for each class: missing ${cov.missing.join(", ")}`);
  const unchecked = Object.entries(actionsOf(g.after))
    .filter(([, a]) => a.source !== "assisted" && a.source !== "human" && a.source !== "tested")
    .map(([n, a]) => `${n} (${a.source ?? "no source"})`);
  if (unchecked.length)
    problems.push(`check every tool against the source first: ${unchecked.join(", ")}`);
  problems.push(...evidenceProblems(g));
  return { applies: true, ok: problems.length === 0, problems };
};

export interface PointsTable {
  new_pack: number;
  verify_pack: number;
  author_verification: number;
  drift_fix: number;
  test_case: number;
  max_test_case_points_per_pr: number;
}

export interface PrChange {
  newPacks: number;
  verifiedPacks: number;
  authorVerifications: number;
  driftFixes: number;
  testCasesAdded: number;
}

export const pointsFor = (t: PointsTable, c: PrChange): number =>
  c.newPacks * t.new_pack +
  c.verifiedPacks * t.verify_pack +
  c.authorVerifications * t.author_verification +
  c.driftFixes * t.drift_fix +
  Math.min(c.testCasesAdded * t.test_case, t.max_test_case_points_per_pr);

export interface Contributor {
  handle: string;
  points: number;
  packs_verified: number;
  packs_drafted: number;
  last_contribution: string;
}

/** Add a merged PR's points to contributors.json content. Stores public handles only. */
export const addPoints = (
  list: Contributor[],
  handle: string,
  points: number,
  c: PrChange,
  date: string,
): Contributor[] => {
  const out = list.map((x) => ({ ...x }));
  let me = out.find((x) => x.handle.toLowerCase() === handle.toLowerCase());
  if (!me) {
    me = { handle, points: 0, packs_verified: 0, packs_drafted: 0, last_contribution: date };
    out.push(me);
  }
  me.points += points;
  me.packs_verified += c.verifiedPacks + c.authorVerifications;
  me.packs_drafted += c.newPacks;
  me.last_contribution = date;
  return out.sort((a, b) => b.points - a.points || a.handle.localeCompare(b.handle));
};
