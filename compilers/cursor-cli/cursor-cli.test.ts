// SPDX-License-Identifier: MIT
// SPDX-FileCopyrightText: 2026 The awesome-agent-permissions Authors

import { describe, expect, it } from "vitest";
import { compileOne, expectGoldens } from "../testing.js";
import { cursorCli } from "./index.js";

describe("cursor-cli compiler", () => {
  it("matches golden files for every profile", () => expectGoldens(cursorCli));

  it("writes Mcp(server:tool) rules and never puts a tool in both lists", () => {
    for (const profile of ["read-only", "standard", "full"] as const) {
      const p = JSON.parse(compileOne(cursorCli, "fixture", profile, "gh").content).permissions;
      expect(p.allow.every((r: string) => /^Mcp\(gh:[a-z_]+\)$/.test(r))).toBe(true);
      expect(p.allow.filter((r: string) => p.deny.includes(r))).toEqual([]);
    }
  });

  it("leaves ask tools out of both lists so Cursor prompts", async () => {
    const f = compileOne(cursorCli, "fixture", "standard");
    expect(f.content).not.toContain("create_item");
    expect(
      await cursorCli.evaluate(f, {
        profile: "standard",
        tool: "create_item",
        serverName: "fixture",
      }),
    ).toBe("ask");
  });

  it("lets deny win over allow, including wildcards", async () => {
    const f = {
      filename: "x",
      warnings: [],
      content: JSON.stringify({ permissions: { allow: ["Mcp(s:*)"], deny: ["Mcp(s:rm)"] } }),
    };
    expect(await cursorCli.evaluate(f, { profile: "full", tool: "rm", serverName: "s" })).toBe(
      "deny",
    );
    expect(await cursorCli.evaluate(f, { profile: "full", tool: "ls", serverName: "s" })).toBe(
      "allow",
    );
  });
});
