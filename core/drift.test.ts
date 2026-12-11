// SPDX-License-Identifier: MIT
// SPDX-FileCopyrightText: 2026 The agent-permission-packs Authors

import { describe, expect, it } from "vitest";
import { parse } from "yaml";
import { decide } from "./decide.js";
import { addDriftTools, diffTools, issueBody, newestInRange, pendingDrift } from "./drift.js";
import type { Pack } from "./model.js";
import { validatePack } from "./validate.js";

const yaml = `# A comment that must survive
id: demo
kind: mcp
server:
  distributions:
    - { type: npm, package: demo-mcp, versions: ">=1.0.0" }
status: verified
verified_by: [alice]
tools:
  get_x: { class: read, source: human } # read only
  old_tool: { class: write, source: human }
`;
const pack = validatePack("p", parse(yaml)).pack as Pack;

describe("drift", () => {
  it("finds added and removed tools", () => {
    expect(diffTools(pack, "1.2.0", ["get_x", "new_b", "new_a"])).toEqual({
      pack: "demo",
      version: "1.2.0",
      added: ["new_a", "new_b"],
      removed: ["old_tool"],
    });
  });

  it("does not report optional tools as removed", () => {
    const p: Pack = {
      ...pack,
      tools: { ...pack.tools, beta_tool: { class: "write", tags: ["optional"] } },
    };
    expect(diffTools(p, "1.2.0", ["get_x", "old_tool"]).removed).toEqual([]);
  });

  it("adds new tools as destructive, keeping comments", () => {
    const out = addDriftTools(yaml, ["delete_all"], "1.2.0");
    expect(out).toContain("# A comment that must survive");
    expect(out).toContain("# read only");
    const updated = validatePack("p", parse(out)).pack as Pack;
    expect(updated.tools?.delete_all).toMatchObject({ class: "destructive", source: "drift" });
    expect(decide(updated, "standard", "delete_all").decision).toBe("deny");
    expect(pendingDrift(updated)).toEqual(["delete_all"]);
  });

  it("changes no other line and quotes its notes like the hand-written ones", () => {
    const out = addDriftTools(yaml, ["delete_all"], "1.2.0");
    const before = yaml.split("\n").filter(Boolean);
    const after = out.split("\n").filter(Boolean);
    expect(after.filter((l) => !before.includes(l))).toEqual([
      '  delete_all: { class: destructive, notes: "added by drift detection in 1.2.0; not yet classed", source: drift }',
    ]);
  });

  it("adds tools inside the tools block when a comment and another block follow it", () => {
    const withAfter = `${yaml}# about constraints\nconstraints:\n  get_x:\n    path: { not_in: ["/etc/*"] }\n`;
    const out = addDriftTools(withAfter, ["odd name"], "1.2.0");
    const parsed = parse(out) as { tools: Record<string, unknown>; constraints: unknown };
    expect(parsed.tools["odd name"]).toMatchObject({ class: "destructive", source: "drift" });
    expect(parsed.constraints).toEqual({ get_x: { path: { not_in: ["/etc/*"] } } });
    expect(out.indexOf('"odd name"')).toBeLessThan(out.indexOf("# about constraints"));
    expect(out).toContain('    path: { not_in: ["/etc/*"] }');
  });

  it("leaves the file alone when nothing was added", () => {
    expect(addDriftTools(yaml, [], "1.2.0")).toBe(yaml);
  });

  it("picks the newest plain release tag in range, ignoring digests and pre-releases", () => {
    const tags = ["main", "sha256-1234.sig", "v2.2.0", "v2.3.0", "v3.0.0", "v2.4.0-rc1", "latest"];
    expect(newestInRange(tags, ">=2.3.0 <3.0.0")).toBe("v2.3.0");
    expect(newestInRange(tags, ">=4.0.0")).toBeUndefined();
  });

  it("writes an issue body that explains both kinds of drift", () => {
    const body = issueBody({ pack: "demo", version: "1.2.0", added: ["a"], removed: ["b"] });
    expect(body).toMatch(/New tools/);
    expect(body).toMatch(/blocks the next release/);
  });
});
