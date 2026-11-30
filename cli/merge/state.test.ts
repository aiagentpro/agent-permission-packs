// SPDX-License-Identifier: MIT
// SPDX-FileCopyrightText: 2026 The awesome-agent-permissions Authors

import { describe, expect, it } from "vitest";
import { CLAUDE, CODEX, CURSOR_CLI, TOOLS, profilesOf } from "./__fixtures__/snippets.js";
import { dialectFor } from "./dialects.js";
import { detectProfile } from "./state.js";

const f = (text: string, label = "file") => ({ text, label });

describe("detectProfile", () => {
  const claude = dialectFor("claude-code");

  it("reports no rules when the file has none for this server", () => {
    const other = JSON.stringify({ permissions: { allow: ["mcp__other__get_item"] } });
    expect(detectProfile(claude, [f(other)], "fixture", TOOLS, profilesOf(CLAUDE))).toEqual({
      state: "no-rules",
    });
    expect(detectProfile(claude, [], "fixture", TOOLS, profilesOf(CLAUDE)).state).toBe("no-rules");
  });

  it("recognises each profile, ignoring unrelated rules and order", () => {
    for (const [profile, snippet] of Object.entries(CLAUDE)) {
      const doc = JSON.parse(snippet);
      doc.permissions.allow = ["Bash(ls)", ...doc.permissions.allow.reverse()];
      doc.model = "opus";
      expect(
        detectProfile(claude, [f(JSON.stringify(doc))], "fixture", TOOLS, profilesOf(CLAUDE)),
      ).toEqual({ state: "profile", profile });
    }
  });

  it("combines rules spread over several files of one target", () => {
    const doc = JSON.parse(CLAUDE.standard);
    const project = JSON.stringify({ permissions: { allow: doc.permissions.allow } });
    const user = JSON.stringify({
      permissions: { ask: doc.permissions.ask, deny: doc.permissions.deny },
    });
    expect(
      detectProfile(claude, [f(project), f(user)], "fixture", TOOLS, profilesOf(CLAUDE)),
    ).toEqual({ state: "profile", profile: "standard" });
  });

  it("reports custom rules", () => {
    const custom = JSON.stringify({ permissions: { allow: ["mcp__fixture__delete_item"] } });
    expect(detectProfile(claude, [f(custom)], "fixture", TOOLS, profilesOf(CLAUDE))).toEqual({
      state: "custom",
    });
  });

  it("reports unknown when there are rules but no compiled profiles to compare", () => {
    expect(detectProfile(claude, [f(CLAUDE.full)], "fixture", TOOLS, undefined)).toEqual({
      state: "unknown",
    });
  });

  it("works for Cursor CLI and Codex", () => {
    expect(
      detectProfile(
        dialectFor("cursor-cli"),
        [f(`// mine\n${CURSOR_CLI.standard}`)],
        "fixture",
        TOOLS,
        profilesOf(CURSOR_CLI),
      ),
    ).toEqual({ state: "profile", profile: "standard" });
    const codexFile = `[mcp_servers.fixture]\ncommand = "npx"\n${CODEX.full.split("\n").slice(2).join("\n")}`;
    expect(
      detectProfile(dialectFor("codex"), [f(codexFile)], "fixture", TOOLS, profilesOf(CODEX)),
    ).toEqual({ state: "profile", profile: "full" });
    expect(
      detectProfile(
        dialectFor("codex"),
        [f('[mcp_servers.fixture]\ncommand = "npx"\n')],
        "fixture",
        TOOLS,
        profilesOf(CODEX),
      ).state,
    ).toBe("no-rules");
  });
});
