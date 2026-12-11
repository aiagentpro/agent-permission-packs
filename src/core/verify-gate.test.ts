// SPDX-License-Identifier: MIT
// SPDX-FileCopyrightText: 2026 The agent-permission-packs Authors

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

describe("check gate (draft to checked)", () => {
  const checked = (tools?: Pack["tools"]): Pack => ({
    ...draft,
    status: "checked",
    checked_against: "demo 1.0.0 source (src/tools.ts)",
    tools: tools ?? {
      get_x: { class: "read", source: "assisted" },
      make_x: { class: "write", source: "assisted" },
      drop_x: { class: "destructive", source: "assisted" },
    },
  });

  it("applies when a pack becomes checked, and needs no human approval", () => {
    const r = gate({ after: checked(), approvals: [] });
    expect(r).toEqual({ applies: true, ok: true, problems: [] });
  });

  it("needs a hand-written case for every class present", () => {
    const r = gate({ after: checked(), cases: cases.slice(0, 2), approvals: [] });
    expect(r.problems.join()).toMatch(/missing destructive/);
  });

  it("needs every tool checked against the source", () => {
    const r = gate({
      after: checked({ ...checked().tools, drop_x: { class: "destructive", source: "heuristic" } }),
      approvals: [],
    });
    expect(r.problems.join()).toMatch(/drop_x \(heuristic\)/);
  });

  it("accepts behaviour-tested tools in a pack that becomes checked, with confirmed evidence", () => {
    const tools = {
      ...checked().tools,
      get_x: { class: "read" as const, source: "tested" as const },
    };
    const evidence = { get_x: { class: "read", result: "confirmed" } };
    expect(gate({ after: checked(tools), evidence, approvals: [] })).toEqual({
      applies: true,
      ok: true,
      problems: [],
    });
  });

  it("refuses a tested tool in a pack that becomes checked without confirmed evidence", () => {
    const tools = {
      ...checked().tools,
      get_x: { class: "read" as const, source: "tested" as const },
    };
    expect(gate({ after: checked(tools), approvals: [] }).problems.join()).toMatch(
      /behaviour\.yaml/,
    );
    const milder = { get_x: { class: "read", result: "error" } };
    expect(
      gate({ after: checked(tools), evidence: milder, approvals: [] }).problems.join(),
    ).toMatch(/get_x: no confirmed behaviour test for class read/);
  });

  it("does not apply to a checked pack that stays checked", () => {
    expect(gate({ before: checked(), after: checked() }).applies).toBe(false);
  });

  it("still requires a person or a behaviour test to move a checked pack to verified", () => {
    const r = gate({ before: checked(), after: verified({ tools: checked().tools }) });
    expect(r.ok).toBe(false);
    expect(r.problems.join()).toMatch(/confirmed by a person .* or a behaviour test/);
  });
});

describe("verify gate with behaviour tests", () => {
  const tested = (extra: Partial<Pack> = {}): Pack => ({
    ...draft,
    status: "verified",
    verified_by_tests: true,
    tools: {
      get_x: { class: "read", source: "tested" },
      make_x: { class: "write", source: "tested" },
      drop_x: { class: "destructive", source: "tested" },
    },
    ...extra,
  });
  const evidence = {
    get_x: { class: "read" as const, result: "confirmed" },
    make_x: { class: "write" as const, result: "confirmed" },
    drop_x: { class: "destructive" as const, result: "confirmed" },
  };

  it("passes when every tested tool has confirmed evidence, with a maintainer approval", () => {
    expect(gate({ after: tested(), evidence })).toEqual({ applies: true, ok: true, problems: [] });
  });

  it("refuses a tested tool without confirmed evidence for its class", () => {
    const r = gate({
      after: tested(),
      evidence: { ...evidence, drop_x: { class: "destructive", result: "milder" } },
    });
    expect(r.problems.join()).toMatch(/drop_x: no confirmed behaviour test/);
    expect(gate({ after: tested(), evidence: undefined }).problems.join()).toMatch(
      /behaviour\.yaml/,
    );
  });

  it("refuses evidence for a different class than the pack says", () => {
    const r = gate({
      after: tested(),
      evidence: { ...evidence, make_x: { class: "read", result: "confirmed" } },
    });
    expect(r.problems.join()).toMatch(/make_x: no confirmed behaviour test for class write/);
  });

  it("still needs the maintainer approval", () => {
    expect(gate({ after: tested(), evidence, approvals: [] }).ok).toBe(false);
  });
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

  it("lets a sole maintainer verify through their own PR only when reviewers.yaml says so", () => {
    const solo = { maintainers: ["maint"], reviewers: [] };
    const own = { prAuthor: "maint", approvals: [], after: verified({ verified_by: ["maint"] }) };
    expect(gate({ ...own, reviewers: solo }).problems.join()).toMatch(/needs an approval/);
    expect(gate({ ...own, reviewers: { ...solo, sole_maintainer: true } }).ok).toBe(true);
  });

  it("ignores the sole-maintainer setting once anyone else can approve, and for other authors", () => {
    const own = { prAuthor: "maint", approvals: [], after: verified({ verified_by: ["maint"] }) };
    expect(gate({ ...own, reviewers: { ...reviewers, sole_maintainer: true } }).ok).toBe(false);
    const solo = { maintainers: ["maint"], reviewers: [], sole_maintainer: true };
    expect(gate({ reviewers: solo, approvals: [] }).ok).toBe(false);
    const authorOwn = verified({ verified_by: ["maint"], verified_by_author: true });
    expect(gate({ ...own, after: authorOwn, reviewers: solo }).ok).toBe(false);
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
