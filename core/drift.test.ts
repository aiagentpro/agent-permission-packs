// SPDX-License-Identifier: MIT
// SPDX-FileCopyrightText: 2026 The awesome-agent-permissions Authors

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
