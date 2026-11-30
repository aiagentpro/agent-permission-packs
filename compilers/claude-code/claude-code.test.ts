// SPDX-License-Identifier: MIT
// SPDX-FileCopyrightText: 2026 The awesome-agent-permissions Authors

import { describe, expect, it } from "vitest";
import { compileOne, expectGoldens } from "../testing.js";
import { claudeCode, claudeServerName } from "./index.js";

describe("claude-code compiler", () => {
  it("matches golden files for every profile", () => expectGoldens(claudeCode));

  it("writes read-only as allow for reads and deny for everything else", () => {
    const p = JSON.parse(compileOne(claudeCode, "fixture", "read-only").content).permissions;
    expect(p.allow).toEqual(["mcp__fixture__get_item", "mcp__fixture__search_items"]);
    expect(p.ask).toEqual([]);
    expect(p.deny).toContain("mcp__fixture__add_member");
  });

  it("keys rules to the user's server name", () => {
    const f = compileOne(claudeCode, "fixture", "standard", "work-github");
    expect(f.content).toContain("mcp__work-github__create_item");
    expect(f.content).not.toContain("mcp__fixture__");
  });

  it("normalises server names the way Claude Code does", () => {
    expect(claudeServerName("my.server")).toBe("my_server");
    expect(compileOne(claudeCode, "fixture", "full", "my.server").warnings.join(" ")).toMatch(
      /written as 'my_server'/,
    );
  });

  it("never writes rules with parentheses and warns about constraints", () => {
    const f = compileOne(claudeCode, "fixture", "full");
    expect(f.content).not.toMatch(/\(/);
    expect(f.warnings.join(" ")).toMatch(/constraint on push_changes \(branch\) needs a gateway/);
  });

  it("evaluates deny before ask before allow, and prompts for unknown tools", async () => {
    const file = {
      filename: "x",
      warnings: [],
      content: JSON.stringify({
        permissions: { allow: ["mcp__s__*"], ask: ["mcp__s__b"], deny: ["mcp__s__c"] },
      }),
    };
    const call = (tool: string) =>
      claudeCode.evaluate(file, { profile: "full", tool, serverName: "s" });
    expect(await call("a")).toBe("allow");
    expect(await call("b")).toBe("ask");
    expect(await call("c")).toBe("deny");
    const empty = { ...file, content: "{}" };
    expect(await claudeCode.evaluate(empty, { profile: "full", tool: "z", serverName: "s" })).toBe(
      "ask",
    );
  });
});
