// SPDX-License-Identifier: MIT
// SPDX-FileCopyrightText: 2026 The awesome-agent-permissions Authors

import { describe, expect, it } from "vitest";
import { compileOne, expectGoldens } from "../testing.js";
import { cursorIde } from "./index.js";

describe("cursor-ide compiler", () => {
  it("matches golden files for every profile", () => expectGoldens(cursorIde));

  it("allowlists only allowed tools", () => {
    const f = compileOne(cursorIde, "fixture", "full");
    expect(JSON.parse(f.content).mcpAllowlist).toEqual([
      "fixture:create_item",
      "fixture:get_item",
      "fixture:search_items",
      "fixture:update_item",
    ]);
  });

  it("always carries the known-issues note", () => {
    for (const profile of ["read-only", "standard", "full"] as const) {
      expect(compileOne(cursorIde, "fixture", profile).warnings.join(" ")).toMatch(/no deny list/);
    }
  });

  it("prompts for anything outside the allowlist, matching case-insensitively", async () => {
    const f = compileOne(cursorIde, "fixture", "read-only");
    expect(
      await cursorIde.evaluate(f, {
        profile: "read-only",
        tool: "GET_ITEM",
        serverName: "fixture",
      }),
    ).toBe("allow");
    expect(
      await cursorIde.evaluate(f, {
        profile: "read-only",
        tool: "delete_item",
        serverName: "fixture",
      }),
    ).toBe("ask");
  });
});
