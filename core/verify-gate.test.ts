// SPDX-License-Identifier: MIT
// SPDX-FileCopyrightText: 2026 The awesome-agent-permissions Authors

import { describe, expect, it } from "vitest";
import type { Pack } from "./model.js";
import { addPoints, pointsFor, verifyGate } from "./verify-gate.js";

const draft: Pack = {
  id: "demo",
  kind: "mcp",
  server: { distributions: [{ type: "remote", url: "https://mcp.demo.example/mcp" }] },
  status: "draft",
  tools: {
    get_x: { class: "read", source: "annotation" },
    make_x: { class: "write", source: "default" },
    drop_x: { class: "destructive", source: "heuristic" },
  },
};
const verified = (extra: Partial<Pack> = {}): Pack => ({
  ...draft,
  status: "verified",
  verified_by: ["alice"],
  tools: {
    get_x: { class: "read", source: "human" },
    make_x: { class: "write", source: "human" },
    drop_x: { class: "destructive", source: "human" },
  },
  ...extra,
});
const cases = [
  { profile: "read-only" as const, tool: "get_x", expect: "allow" as const },
  { profile: "standard" as const, tool: "make_x", expect: "ask" as const },
  { profile: "standard" as const, tool: "drop_x", expect: "deny" as const },
];
const reviewers = { maintainers: ["maint"], reviewers: ["rev1", "rev2"] };
const gate = (over: Partial<Parameters<typeof verifyGate>[0]>) =>
  verifyGate({
    before: draft,
    after: verified(),
    cases,
    prAuthor: "alice",
    approvals: ["maint"],
    reviewers,
    ...over,
  });

describe("verify gate", () => {
  it("does not apply unless a pack becomes verified", () => {
    expect(gate({ after: draft }).applies).toBe(false);
    expect(gate({ before: verified() }).applies).toBe(false);
  });

  it("passes a complete verification with one trusted approval", () => {
    expect(gate({})).toEqual({ applies: true, ok: true, problems: [] });
  });

  it("needs a hand-written case for every class present", () => {
    expect(gate({ cases: cases.slice(0, 2) }).problems.join()).toMatch(/missing destructive/);
  });

  it("needs every tool reviewed by a person", () => {
    const after = verified({
      tools: { ...verified().tools, get_x: { class: "read", source: "annotation" } },
    });
    expect(gate({ after }).problems.join()).toMatch(/get_x \(annotation\)/);
  });

  it("does not accept AI-assisted classes as reviewed", () => {
    const after = verified({
      tools: { ...verified().tools, drop_x: { class: "destructive", source: "assisted" } },
    });
    expect(gate({ after }).problems.join()).toMatch(/drop_x \(assisted\)/);
  });

  it("needs the PR author in verified_by", () => {
    expect(gate({ prAuthor: "mallory" }).problems.join()).toMatch(/add the PR author \(mallory\)/);
  });

  it("ignores self-approval and untrusted approvals", () => {
    expect(gate({ approvals: ["alice", "random"] }).ok).toBe(false);
    expect(gate({ approvals: ["REV1"] }).ok).toBe(true);
  });

  it("needs two independent approvals when a server author verifies their own pack", () => {
    const after = verified({ verified_by_author: true });
    expect(gate({ after, approvals: ["rev1"] }).problems.join()).toMatch(/needs 2 approvals/);
    expect(gate({ after, approvals: ["rev1", "rev2"] }).ok).toBe(true);
  });
});

describe("points", () => {
  const table = {
    new_pack: 5,
    verify_pack: 10,
    author_verification: 10,
    drift_fix: 3,
    test_case: 1,
    max_test_case_points_per_pr: 10,
  };
  it("adds up a PR and caps test-case points", () => {
    expect(
      pointsFor(table, {
        newPacks: 1,
        verifiedPacks: 1,
        authorVerifications: 0,
        driftFixes: 0,
        testCasesAdded: 50,
      }),
    ).toBe(25);
  });
  it("updates contributors and keeps them sorted", () => {
    const c = {
      newPacks: 1,
      verifiedPacks: 0,
      authorVerifications: 0,
      driftFixes: 0,
      testCasesAdded: 0,
    };
    let list = addPoints([], "bob", 5, c, "2026-12-01");
    list = addPoints(list, "amy", 12, { ...c, verifiedPacks: 1 }, "2026-12-02");
    list = addPoints(list, "BOB", 10, c, "2026-12-03");
    expect(list.map((x) => [x.handle, x.points, x.packs_drafted])).toEqual([
      ["bob", 15, 2],
      ["amy", 12, 1],
    ]);
    expect(JSON.stringify(list)).not.toMatch(/@/);
  });
});
