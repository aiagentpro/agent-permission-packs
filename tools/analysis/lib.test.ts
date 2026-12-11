// SPDX-License-Identifier: MIT
// SPDX-FileCopyrightText: 2026 The agent-permission-packs Authors

import { describe, expect, it } from "vitest";
import type { Pack } from "../../src/core/model.js";
import {
  agreement,
  barChart,
  draftVsTested,
  onePerPack,
  sample,
  statsFor,
  summarise,
} from "./lib.js";

const pack = (id: string, tools: Pack["tools"]): Pack => ({
  id,
  kind: "mcp",
  server: { distributions: [{ type: "remote", url: "https://x.example/mcp" }] },
  status: "draft",
  tools,
});

describe("finding", () => {
  const a = statsFor(
    pack("a", {
      get: { class: "read", source: "annotation" },
      rm: { class: "destructive", source: "annotation" },
    }),
    1,
  );
  const b = statsFor(
    pack("b", {
      list: { class: "read", source: "default" },
      add_member: { class: "privilege", source: "heuristic" },
    }),
    2,
  );
  const c = statsFor(pack("c", { get: { class: "read", source: "annotation" } }), 3);

  it("counts dangerous servers, privilege tools and annotation coverage", () => {
    const f = summarise([a, b, c], 2);
    expect(f.dangerousShare).toBe(66.7);
    expect(f.privilegeShare).toBe(33.3);
    expect(f.annotatedToolShare).toBe(60);
    expect(f.failedToStart).toBe(2);
    expect(f.topPrivilegeTools).toEqual([["add_member", 1]]);
  });

  it("counts a dangerous server as having a safe default only when its docs show one", () => {
    const f = summarise([a, b, c], 0, { safeDefaults: new Set(["a"]) });
    expect(f.dangerousShare).toBe(66.7);
    expect(f.noSafeDefaultShare).toBe(33.3);
    expect(f.safeDefaultServers).toBe(1);
    expect(summarise([a, b, c], 0).noSafeDefaultShare).toBe(66.7);
  });

  it("measures how many installs in the sample verified packs cover", () => {
    const v = statsFor({ ...pack("v", { get: { class: "read" } }), status: "verified" }, 4, 30);
    const d = statsFor(pack("d", { get: { class: "read" } }), 5, 70);
    expect(v.verified).toBe(true);
    expect(summarise([v, d], 0).verifiedInstallCoverage).toBe(30);
    expect(summarise([a], 0).verifiedInstallCoverage).toBe(0);
  });

  it("takes annotation shares from automatic drafts only, whose sources still show the annotations", () => {
    const checked = statsFor(
      { ...pack("k", { get: { class: "read", source: "assisted" } }), status: "checked" },
      4,
    );
    expect(a.draft).toBe(true);
    expect(checked.draft).toBe(false);
    // a, b, c have 5 tools, 3 from annotations; the checked pack's tool is left out of the share.
    expect(summarise([a, b, c, checked], 0).annotatedToolShare).toBe(60);
    expect(summarise([a, b, c, checked], 0).tools).toBe(6);
  });

  it("draws the same sample every time", () => {
    const xs = Array.from({ length: 100 }, (_, i) => i);
    expect(sample(xs, 5, 42)).toEqual(sample(xs, 5, 42));
    expect(new Set(sample(xs, 50, 7)).size).toBe(50);
  });

  it("measures agreement and which way the mistakes go", () => {
    expect(
      agreement([
        { id: "a", tool: "x", auto: "destructive", human: "write" },
        { id: "a", tool: "y", auto: "read", human: "read" },
        { id: "a", tool: "z", auto: "write", human: "privilege" },
        { id: "a", tool: "w", auto: "read", human: "read" },
      ]),
    ).toEqual({ tools: 4, agreement: 50, tooStrict: 1, tooLoose: 1 });
  });

  it("draws an escaped SVG bar chart", () => {
    const svg = barChart("A <b>", [["x & y", 50]]);
    expect(svg).toMatch(/^<svg/);
    expect(svg).toContain("A &lt;b>");
    expect(svg).toContain("x &amp; y");
  });
});

describe("first drafts against behaviour-tested classes", () => {
  it("compares only tools the tests confirmed and the draft had", () => {
    const tested = {
      ...pack("p", {
        a: { class: "write", source: "tested" },
        b: { class: "destructive", source: "tested" },
        c: { class: "read", source: "human" },
        d: { class: "egress", source: "tested" },
      }),
      status: "verified" as const,
    };
    const draft = { a: "write", b: "write", c: "write" } as const;
    expect(draftVsTested("p", draft, tested)).toEqual([
      { id: "p", tool: "a", auto: "write", human: "write" },
      { id: "p", tool: "b", auto: "write", human: "destructive" },
    ]);
  });
});

describe("one row per pack", () => {
  it("counts a pack once when several seed entries resolve to it, adding their installs", () => {
    const p = pack("dup", { get_x: { class: "read", source: "annotation" } });
    const q = pack("other", { get_y: { class: "read", source: "annotation" } });
    const rows = onePerPack([statsFor(p, 9, 2), statsFor(q, 3, 1), statsFor(p, 4, 5)]);
    expect(rows.map((r) => [r.id, r.rank, r.installs])).toEqual([
      ["dup", 4, 7],
      ["other", 3, 1],
    ]);
  });
});
