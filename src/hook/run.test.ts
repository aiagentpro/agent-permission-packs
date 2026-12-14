// SPDX-License-Identifier: MIT
// SPDX-FileCopyrightText: 2026 The agent-permission-packs Authors

import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import type { Io } from "../cli/context.js";
import { loadScanConfig } from "../cli/scan/sources.js";
import { decide } from "../core/decide.js";
import { PROFILES, type Pack } from "../core/model.js";
import { loadPackDir } from "../core/packs.js";
import { parseToolName } from "./resolve.js";
import { type HookKind, hookOptions, runHook } from "./run.js";
import { buildTable, lookup } from "./table.js";

const fixture = (id: string): Pack =>
  loadPackDir(join(import.meta.dirname, "..", "compilers", "__fixtures__", id)).pack as Pack;
const packs = [fixture("fixture"), fixture("draft")];
const table = buildTable(packs, "0.0.0", loadScanConfig());

/** A project folder whose .mcp.json and .codex/config.toml name the fixture servers. */
const project = (): { io: Io; cwd: string } => {
  const cwd = mkdtempSync(join(tmpdir(), "aap-hook-"));
  const home = mkdtempSync(join(tmpdir(), "aap-home-"));
  writeFileSync(
    join(cwd, ".mcp.json"),
    JSON.stringify({
      mcpServers: {
        "my items": { command: "npx", args: ["-y", "@example/fixture-mcp@1.2.0"] },
        hosted: { type: "http", url: "https://mcp.example.com/mcp" },
        // Named like the fixture pack, but runs something else: the name must not select the pack.
        fixture: { command: "npx", args: ["-y", "some-other-server"] },
      },
    }),
  );
  mkdirSync(join(cwd, ".codex"));
  writeFileSync(
    join(cwd, ".codex", "config.toml"),
    '[mcp_servers.items]\ncommand = "npx"\nargs = ["-y", "@example/fixture-mcp"]\n',
  );
  const io: Io = {
    cwd: home,
    env: { HOME: home },
    platform: process.platform === "win32" ? "win32" : process.platform,
    homedir: () => home,
    stdout: () => {},
    stderr: () => {},
  };
  return { io, cwd };
};

const call = (kind: HookKind, tool: string, profile = "standard", env = {}) => {
  const { io, cwd } = project();
  const out = runHook(
    kind,
    { tool_name: tool, tool_input: {}, cwd },
    table,
    io,
    hookOptions({ AAP_PROFILE: profile, ...env }),
  );
  return out ? (JSON.parse(out) as { hookSpecificOutput: Record<string, unknown> }) : undefined;
};

const claude = (tool: string, profile?: string, env?: Record<string, string>) =>
  call("claude-code", tool, profile, env)?.hookSpecificOutput.permissionDecision;

describe("decision table", () => {
  it("agrees with the reference engine for every tool and profile, unknown tools included", () => {
    const pack = fixture("fixture");
    const row = table.packs.find((p) => p.id === "fixture");
    if (!row) throw new Error("fixture missing from the table");
    for (const profile of PROFILES) {
      for (const tool of [...Object.keys(pack.tools ?? {}), "not_a_tool"])
        expect(lookup(row, profile, tool).decision).toBe(decide(pack, profile, tool).decision);
    }
  });
});

describe("parsing tool names", () => {
  it("splits server and tool, keeping __ inside the tool name", () => {
    expect(parseToolName("mcp__srv__do__thing")).toEqual({ server: "srv", tool: "do__thing" });
    expect(parseToolName("Bash")).toBeUndefined();
  });
});

describe("Claude Code hook", () => {
  it("allows reads, asks for writes and blocks destructive tools in the standard profile", () => {
    expect(claude("mcp__my_items__get_item")).toBe("allow");
    expect(claude("mcp__my_items__create_item")).toBe("ask");
    expect(claude("mcp__my_items__delete_item")).toBe("deny");
    expect(claude("mcp__my_items__add_member")).toBe("deny");
  });

  it("follows the profile, and treats a tool the pack does not list as destructive", () => {
    expect(claude("mcp__my_items__create_item", "read-only")).toBe("deny");
    expect(claude("mcp__my_items__create_item", "full")).toBe("allow");
    expect(claude("mcp__my_items__brand_new_tool", "full")).toBe("ask");
    expect(claude("mcp__my_items__brand_new_tool")).toBe("deny");
  });

  it("explains the decision to the agent", () => {
    const out = call("claude-code", "mcp__my_items__delete_item")?.hookSpecificOutput;
    expect(out).toMatchObject({ hookEventName: "PreToolUse" });
    expect(out?.permissionDecisionReason).toMatch(
      /delete_item blocked by the fixture pack \(standard/,
    );
  });

  it("gives no decision when it cannot place the call", () => {
    expect(claude("Bash")).toBeUndefined(); // not an MCP tool
    expect(claude("mcp__unknown_server__get_item")).toBeUndefined(); // not configured
    expect(claude("mcp__fixture__get_item")).toBeUndefined(); // named like a pack, runs something else
    expect(claude("mcp__hosted__anything")).toBeUndefined(); // draft pack
  });

  it("uses draft packs only when asked to", () => {
    expect(claude("mcp__hosted__anything", "standard", { AAP_INCLUDE_DRAFTS: "1" })).toBe("deny");
  });

  it("falls back to read-only for a mistyped profile, and says so", () => {
    const out = call("claude-code", "mcp__my_items__create_item", "ful")?.hookSpecificOutput;
    expect(out?.permissionDecision).toBe("deny");
    expect(out?.permissionDecisionReason).toMatch(/profile 'ful' is not one of/);
  });

  it("reads the profile from the Claude Code plugin option first", () => {
    expect(
      hookOptions({ CLAUDE_PLUGIN_OPTION_PROFILE: "full", AAP_PROFILE: "read-only" }).profile,
    ).toBe("full");
  });
});

describe("Codex hooks", () => {
  it("PreToolUse denies what the pack blocks and stays silent otherwise", () => {
    expect(call("codex-pre", "mcp__items__delete_item")?.hookSpecificOutput).toMatchObject({
      hookEventName: "PreToolUse",
      permissionDecision: "deny",
    });
    expect(call("codex-pre", "mcp__items__get_item")).toBeUndefined();
    expect(call("codex-pre", "mcp__items__create_item")).toBeUndefined();
  });

  it("PermissionRequest approves allowed tools, refuses blocked ones and leaves asks to the prompt", () => {
    expect(call("codex-permission", "mcp__items__get_item")?.hookSpecificOutput).toEqual({
      hookEventName: "PermissionRequest",
      decision: { behavior: "allow" },
    });
    expect(
      call("codex-permission", "mcp__items__delete_item")?.hookSpecificOutput.decision,
    ).toMatchObject({ behavior: "deny" });
    expect(call("codex-permission", "mcp__items__create_item")).toBeUndefined();
  });

  it("only uses servers from the Codex config", () => {
    expect(call("codex-pre", "mcp__my_items__delete_item")).toBeUndefined();
  });

  it("finds servers in a config folder moved with CODEX_HOME or CLAUDE_CONFIG_DIR", () => {
    const home = mkdtempSync(join(tmpdir(), "aap-home-"));
    const moved = mkdtempSync(join(tmpdir(), "aap-moved-"));
    const cwd = mkdtempSync(join(tmpdir(), "aap-proj-"));
    writeFileSync(
      join(moved, "config.toml"),
      '[mcp_servers.items]\ncommand = "npx"\nargs = ["-y", "@example/fixture-mcp"]\n',
    );
    writeFileSync(
      join(moved, ".claude.json"),
      JSON.stringify({
        mcpServers: { items: { command: "npx", args: ["-y", "@example/fixture-mcp"] } },
      }),
    );
    const io = (env: Record<string, string>): Io => ({
      cwd,
      env: { HOME: home, ...env },
      platform: process.platform === "win32" ? "win32" : process.platform,
      homedir: () => home,
      stdout: () => {},
      stderr: () => {},
    });
    const run = (kind: HookKind, env: Record<string, string>) =>
      runHook(kind, { tool_name: "mcp__items__delete_item", cwd }, table, io(env), hookOptions({}));
    expect(run("codex-pre", {})).toBeUndefined();
    expect(run("codex-pre", { CODEX_HOME: moved })).toContain('"deny"');
    expect(run("claude-code", {})).toBeUndefined();
    expect(run("claude-code", { CLAUDE_CONFIG_DIR: moved })).toContain('"deny"');
  });
});
