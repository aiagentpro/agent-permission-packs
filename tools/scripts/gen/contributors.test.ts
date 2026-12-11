// SPDX-License-Identifier: MIT
// SPDX-FileCopyrightText: 2026 The agent-permission-packs Authors

import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { fixtureRepo, repoRoot } from "./__fixtures__/packs.js";
import { loadSiteConfig } from "./config.js";
import {
  type Contributor,
  mergedPrsUrl,
  rankContributors,
  validateContributors,
} from "./contributors.js";
import { buildSite, renderLeaderboard } from "./site.js";

const cfg = loadSiteConfig(repoRoot);
const c = (handle: string, points: number, verified = 0, drafted = 0): Contributor => ({
  handle,
  points,
  packs_verified: verified,
  packs_drafted: drafted,
  last_contribution: "2026-12-01",
});

describe("contributors.json schema", () => {
  it("accepts the committed file and a well-formed list", () => {
    expect(
      validateContributors(
        JSON.parse(readFileSync(join(repoRoot, ".github", "contributors.json"), "utf8")),
      ),
    ).toEqual([]);
    expect(validateContributors([c("octocat", 10, 1, 2), c("mona-lisa", 0)])).toEqual([]);
  });

  it("rejects emails, unknown fields and anything that is not a public handle", () => {
    expect(validateContributors([c("someone@example.com", 1)])).not.toEqual([]);
    expect(validateContributors([{ ...c("octocat", 1), email: "x@example.com" }])).not.toEqual([]);
    expect(validateContributors([c("-leading-dash", 1)])).not.toEqual([]);
    expect(validateContributors([c("double--dash", 1)])).not.toEqual([]);
    expect(validateContributors([c("a".repeat(40), 1)])).not.toEqual([]);
  });

  it("rejects missing fields, negative or fractional counts and bad dates", () => {
    const { points: _, ...noPoints } = c("octocat", 1);
    expect(validateContributors([noPoints])).not.toEqual([]);
    expect(validateContributors([c("octocat", -1)])).not.toEqual([]);
    expect(validateContributors([c("octocat", 1.5)])).not.toEqual([]);
    expect(
      validateContributors([{ ...c("octocat", 1), last_contribution: "01/12/2026" }]),
    ).not.toEqual([]);
    expect(validateContributors([{ ...c("octocat", 1), last_contribution: "2026-02-30" }])).toEqual(
      ["/0/last_contribution: '2026-02-30' is not a real date"],
    );
    expect(validateContributors({})).not.toEqual([]);
  });

  it("rejects the same handle twice, whatever the case", () => {
    expect(validateContributors([c("Octocat", 1), c("octocat", 2)])).toEqual([
      "/1/handle: duplicate handle 'octocat'",
    ]);
  });
});

describe("leaderboard ranking", () => {
  it("ranks by points, then packs verified, then packs drafted, then handle", () => {
    const ranked = rankContributors([
      c("zed", 10, 0, 5),
      c("amy", 10, 1, 0),
      c("bob", 30),
      c("cat", 10, 0, 5),
      c("Dan", 10, 0, 1),
    ]);
    expect(ranked.map((r) => [r.rank, r.handle])).toEqual([
      [1, "bob"],
      [2, "amy"],
      [3, "cat"],
      [3, "zed"],
      [5, "Dan"],
    ]);
  });

  it("handles an empty list", () => {
    expect(rankContributors([])).toEqual([]);
  });
});

describe("leaderboard page", () => {
  it("links each profile and a search for their merged PRs, and never shows an email", () => {
    const md = renderLeaderboard(rankContributors([c("octocat", 5, 1), c("hubot", 2)]), cfg);
    expect(md).toContain('href="https://github.com/octocat">@octocat</a>');
    expect(md).toContain(`href="${mergedPrsUrl("octocat", cfg).replace(/&/g, "&amp;")}"`);
    expect(mergedPrsUrl("octocat", cfg)).toBe(
      `${cfg.repo_url}/pulls?q=is%3Apr%20is%3Amerged%20author%3Aoctocat`,
    );
    expect(md.indexOf("@octocat")).toBeLessThan(md.indexOf("@hubot"));
    expect(md).not.toMatch(/[A-Za-z0-9._%+-]+@[A-Za-z0-9-]+\.[A-Za-z]{2,}/);
  });

  it("shows an invitation when nobody has contributed yet", () => {
    expect(renderLeaderboard([], cfg)).toContain("No contributions recorded yet.");
  });

  it("is built into the site, and an invalid contributors.json fails the build", () => {
    const root = fixtureRepo();
    writeFileSync(join(root, ".github", "contributors.json"), JSON.stringify([c("octocat", 3, 1)]));
    const out = mkdtempSync(join(tmpdir(), "aap-board-"));
    buildSite(root, out);
    expect(readFileSync(join(out, "leaderboard", "index.html"), "utf8")).toContain("@octocat");

    writeFileSync(
      join(root, ".github", "contributors.json"),
      JSON.stringify([{ handle: "a@b.co" }]),
    );
    expect(() => buildSite(root, mkdtempSync(join(tmpdir(), "aap-board-")))).toThrow(
      /contributors\.json/,
    );
  });
});
