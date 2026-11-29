// SPDX-License-Identifier: MIT
// SPDX-FileCopyrightText: 2026 The awesome-agent-permissions Authors

import { describe, expect, it } from "vitest";
import { decide, globMatch } from "./decide.js";
import type { Decision, Pack, ProfileName, RiskClass } from "./model.js";
import {
  checkCasesAgainstReference,
  classCoverage,
  unknownToolCases,
  validateTests,
} from "./tests-file.js";

const pack: Pack = {
  id: "demo",
  kind: "mcp",
  server: { distributions: [{ type: "npm", package: "demo-mcp", versions: ">=1.0.0" }] },
  status: "draft",
  tools: {
    t_read: { class: "read" },
    t_write: { class: "write" },
    t_destructive: { class: "destructive" },
    t_privilege: { class: "privilege" },
    t_egress: { class: "egress" },
  },
  constraints: {
    t_destructive: {
      branch: { not_in: ["main", "master", "release/*"] },
      requires: "gateway-inspection",
    },
    t_write: { path: { matches: "^docs/" }, requires: "gateway-inspection" },
  },
};

const matrix: [RiskClass, Record<ProfileName, Decision>][] = [
  ["read", { "read-only": "allow", standard: "allow", full: "allow" }],
  ["write", { "read-only": "deny", standard: "ask", full: "allow" }],
  ["destructive", { "read-only": "deny", standard: "deny", full: "ask" }],
  ["privilege", { "read-only": "deny", standard: "deny", full: "ask" }],
  ["egress", { "read-only": "deny", standard: "ask", full: "ask" }],
];

describe("decide: canonical matrix", () => {
  for (const [cls, row] of matrix) {
    for (const [profile, expected] of Object.entries(row) as [ProfileName, Decision][]) {
      it(`${profile} gives ${expected} for ${cls}`, () => {
        expect(decide(pack, profile, `t_${cls}`).decision).toBe(expected);
      });
    }
  }
});

describe("decide: unknown tools", () => {
  it("treats a tool missing from the pack as destructive", () => {
    expect(decide(pack, "read-only", "new_tool")).toMatchObject({
      decision: "deny",
      known: false,
      class: "destructive",
    });
    expect(decide(pack, "standard", "new_tool").decision).toBe("deny");
    expect(decide(pack, "full", "new_tool").decision).toBe("ask");
  });
});

describe("decide: constraints", () => {
  const args = (branch: string) => ({ args: { branch }, argSupport: "glob" as const });

  it("ignores constraints when the target cannot inspect arguments", () => {
    expect(decide(pack, "full", "t_destructive", { args: { branch: "main" } }).decision).toBe(
      "ask",
    );
  });

  it("denies a call that breaks a glob constraint on a gateway", () => {
    expect(decide(pack, "full", "t_destructive", args("main")).decision).toBe("deny");
    expect(decide(pack, "full", "t_destructive", args("release/1.2")).decision).toBe("deny");
    expect(decide(pack, "full", "t_destructive", args("feature/x")).decision).toBe("ask");
  });

  it("denies when a constrained argument is missing", () => {
    expect(decide(pack, "full", "t_destructive", { args: {}, argSupport: "glob" }).decision).toBe(
      "deny",
    );
  });

  it("applies regex rules only on targets with regex support", () => {
    const opts = (support: "glob" | "regex") => ({
      args: { path: "src/a.ts" },
      argSupport: support,
    });
    expect(decide(pack, "full", "t_write", opts("glob")).decision).toBe("allow");
    expect(decide(pack, "full", "t_write", opts("regex")).decision).toBe("deny");
    expect(
      decide(pack, "full", "t_write", { args: { path: "docs/a.md" }, argSupport: "regex" })
        .decision,
    ).toBe("allow");
  });

  it("never loosens a class decision", () => {
    expect(decide(pack, "read-only", "t_destructive", args("feature/x")).decision).toBe("deny");
  });
});

describe("globMatch", () => {
  it("treats only * as a wildcard", () => {
    expect(globMatch("release/*", "release/1.0")).toBe(true);
    expect(globMatch("a.b", "aXb")).toBe(false);
    expect(globMatch("main", "main2")).toBe(false);
  });
});

describe("tests.yaml", () => {
  it("accepts valid cases", () => {
    const r = validateTests("tests.yaml", {
      cases: [{ profile: "read-only", tool: "t_destructive", expect: "deny" }],
    });
    expect(r.issues).toEqual([]);
  });

  it("rejects malformed cases with a clear path", () => {
    const r = validateTests("tests.yaml", {
      cases: [{ profile: "admin", tool: "x", expect: "maybe" }],
    });
    const text = r.issues.map((i) => `${i.path}: ${i.message}`).join("\n");
    expect(text).toMatch(/cases\.0\.profile: must be one of read-only, standard, full/);
    expect(text).toMatch(/cases\.0\.expect: must be one of allow, ask, deny/);
  });

  it("rejects an empty file", () => {
    expect(validateTests("tests.yaml", {}).issues.length).toBeGreaterThan(0);
  });

  it("checks cases against the reference engine", () => {
    const results = checkCasesAgainstReference(pack, [
      { profile: "read-only", tool: "t_destructive", expect: "deny" },
      { profile: "standard", tool: "t_write", expect: "allow" },
    ]);
    expect(results.map((r) => r.ok)).toEqual([true, false]);
  });

  it("reports class coverage for the verification gate", () => {
    const cov = classCoverage(pack, [
      { profile: "read-only", tool: "t_read", expect: "allow" },
      { profile: "read-only", tool: "t_privilege", expect: "deny" },
    ]);
    expect(cov.covered).toEqual(["read", "privilege"]);
    expect(cov.missing).toEqual(["write", "destructive", "egress"]);
  });

  it("flags cases for tools the pack does not have, except deliberate unknown-tool cases", () => {
    const bad = unknownToolCases(pack, [
      { profile: "full", tool: "typo_tool", expect: "ask" },
      { profile: "full", tool: "__unknown_tool__", expect: "ask" },
    ]);
    expect(bad.map((c) => c.tool)).toEqual(["typo_tool"]);
  });
});
