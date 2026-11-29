// SPDX-License-Identifier: MIT
// SPDX-FileCopyrightText: 2026 The awesome-agent-permissions Authors

import { existsSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import { chmodSync, mkdirSync, symlinkSync } from "node:fs";
import { join } from "node:path";
import { parse as parseToml } from "@decimalturn/toml-patch";
import { afterAll, describe, expect, it } from "vitest";
import { tempDir } from "../__fixtures__/io.js";
import { CLAUDE, CODEX, CURSOR_CLI, CURSOR_IDE, TOOLS, all } from "./__fixtures__/snippets.js";
import { loadDialects, parseDialect } from "./dialects.js";
import {
  MergeError,
  type MergeRequest,
  applyMerge,
  colorDiff,
  planDiff,
  planMerge,
  unifiedDiff,
} from "./index.js";

const temps: string[] = [];
afterAll(() => {
  for (const t of temps) rmSync(t, { recursive: true, force: true });
});
const dir = () => {
  const d = tempDir("aap-merge-");
  temps.push(d);
  return d;
};

const req = (over: Partial<MergeRequest> & { file: string }): MergeRequest => ({
  target: "claude-code",
  serverName: "fixture",
  tools: TOOLS,
  snippet: CLAUDE["read-only"],
  known: all(CLAUDE),
  label: "settings.json",
  ...over,
});

/** Plan and apply in one step, returning the new text. */
const merge = (r: MergeRequest): string => {
  const plan = planMerge(r);
  applyMerge(plan);
  return readFileSync(r.file, "utf8");
};

const CLAUDE_SETTINGS = `{
  "model": "opus",
  "permissions": {
    "allow": [
      "Bash(npm test)",
      "mcp__other__get_item"
    ],
    "deny": [
      "Read(./.env)"
    ],
    "additionalDirectories": ["../shared"]
  },
  "env": {
    "FOO": "bar"
  }
}
`;

describe("merge into Claude Code settings (JSON)", () => {
  it("creates the file and its parent folder when missing", () => {
    const file = join(dir(), ".claude", "settings.json");
    const plan = planMerge(req({ file }));
    expect(plan.created).toBe(true);
    expect(plan.changed).toBe(true);
    expect(planDiff(plan)).toMatch(/^--- \/dev\/null\n\+\+\+ b\/settings\.json/m);
    applyMerge(plan);
    expect(JSON.parse(readFileSync(file, "utf8"))).toEqual({
      permissions: {
        allow: ["mcp__fixture__get_item", "mcp__fixture__search_items"],
        deny: [
          "mcp__fixture__add_member",
          "mcp__fixture__create_item",
          "mcp__fixture__delete_item",
        ],
      },
    });
    expect(existsSync(`${file}.bak`)).toBe(false);
  });

  it("keeps unrelated keys, their order, two-space indentation and other rules", () => {
    const file = join(dir(), "settings.json");
    writeFileSync(file, CLAUDE_SETTINGS);
    expect(merge(req({ file }))).toBe(`{
  "model": "opus",
  "permissions": {
    "allow": [
      "Bash(npm test)",
      "mcp__other__get_item",
      "mcp__fixture__get_item",
      "mcp__fixture__search_items"
    ],
    "deny": [
      "Read(./.env)",
      "mcp__fixture__add_member",
      "mcp__fixture__create_item",
      "mcp__fixture__delete_item"
    ],
    "additionalDirectories": ["../shared"]
  },
  "env": {
    "FOO": "bar"
  }
}
`);
  });

  it("is idempotent", () => {
    const file = join(dir(), "settings.json");
    writeFileSync(file, CLAUDE_SETTINGS);
    const once = merge(req({ file }));
    const again = planMerge(req({ file }));
    expect(again.changed).toBe(false);
    expect(again.after).toBe(once);
    expect(planDiff(again)).toBe("");
    expect(applyMerge(again)).toEqual({ written: false });
  });

  it("replaces the pack's rules when switching profile and leaves other servers alone", () => {
    const file = join(dir(), "settings.json");
    writeFileSync(file, CLAUDE_SETTINGS);
    merge(req({ file }));
    const plan = planMerge(req({ file, snippet: CLAUDE.standard }));
    expect(plan.conflicts).toEqual([]);
    expect(plan.removed).toEqual([{ list: "deny", rule: "mcp__fixture__create_item" }]);
    expect(plan.added).toEqual([{ list: "ask", rule: "mcp__fixture__create_item" }]);
    applyMerge(plan);
    const doc = JSON.parse(readFileSync(file, "utf8"));
    expect(doc.permissions.allow).toEqual([
      "Bash(npm test)",
      "mcp__other__get_item",
      "mcp__fixture__get_item",
      "mcp__fixture__search_items",
    ]);
    expect(doc.permissions.ask).toEqual(["mcp__fixture__create_item"]);
    expect(doc.permissions.deny).toEqual([
      "Read(./.env)",
      "mcp__fixture__add_member",
      "mcp__fixture__delete_item",
    ]);
    // And back again: the ask list, now empty of owned rules, is removed.
    const back = JSON.parse(merge(req({ file, snippet: CLAUDE["read-only"] })));
    expect(back.permissions.ask).toBeUndefined();
    expect(back.permissions.deny).toContain("mcp__fixture__create_item");
  });

  it("keeps rules for the same server name under another alias untouched", () => {
    const file = join(dir(), "settings.json");
    writeFileSync(file, CLAUDE_SETTINGS);
    merge(req({ file }));
    const text = merge(req({ file, serverName: "work-fixture", snippet: aliasSnippet() }));
    const doc = JSON.parse(text);
    expect(doc.permissions.allow).toContain("mcp__fixture__get_item");
    expect(doc.permissions.allow).toContain("mcp__work-fixture__get_item");
  });

  it("reports a user rule for a pack tool in a list no profile uses, and keeps it", () => {
    const file = join(dir(), "settings.json");
    writeFileSync(
      file,
      JSON.stringify({ permissions: { allow: ["mcp__fixture__delete_item"] } }, null, 2),
    );
    const plan = planMerge(req({ file }));
    expect(plan.conflicts).toEqual([
      expect.objectContaining({
        kind: "user-rule",
        list: "allow",
        rule: "mcp__fixture__delete_item",
        message: expect.stringMatching(/the chosen profile puts it in deny/),
      }),
    ]);
    expect(JSON.parse(plan.after).permissions.allow).toContain("mcp__fixture__delete_item");
    const replaced = planMerge(req({ file, onConflict: "replace" }));
    expect(JSON.parse(replaced.after).permissions.allow).not.toContain("mcp__fixture__delete_item");
  });

  it("treats every owned rule as replaceable when no profiles are known", () => {
    const file = join(dir(), "settings.json");
    writeFileSync(file, JSON.stringify({ permissions: { allow: ["mcp__fixture__delete_item"] } }));
    const plan = planMerge(req({ file, known: undefined }));
    expect(plan.conflicts).toEqual([]);
    expect(JSON.parse(plan.after).permissions.allow).not.toContain("mcp__fixture__delete_item");
  });

  it("reports broad rules and modes that undercut the profile, without touching them", () => {
    const file = join(dir(), "settings.json");
    const original = {
      permissions: {
        defaultMode: "bypassPermissions",
        allow: ["mcp__fixture", "mcp__fixture__*", "mcp__fixture__brand_new_tool", "mcp__*"],
        deny: ["mcp__other"],
      },
    };
    writeFileSync(file, JSON.stringify(original, null, 2));
    const plan = planMerge(req({ file }));
    expect(plan.conflicts.map((c) => [c.kind, c.rule])).toEqual([
      ["server-wide", "mcp__fixture"],
      ["wildcard", "mcp__fixture__*"],
      ["unknown-tool", "mcp__fixture__brand_new_tool"],
      ["wildcard", "mcp__*"],
      ["dangerous-mode", undefined],
    ]);
    expect(plan.conflicts[0]?.message).toMatch(/allows every tool of 'fixture'/);
    expect(plan.conflicts[4]?.message).toMatch(/bypassPermissions/);
    const after = JSON.parse(plan.after);
    expect(after.permissions.defaultMode).toBe("bypassPermissions");
    expect(after.permissions.allow.slice(0, 4)).toEqual(original.permissions.allow);
  });

  it("refuses invalid JSON and leaves the file untouched, without quoting it", () => {
    const file = join(dir(), "settings.json");
    const broken = '{\n  "env": { "TOKEN": "FAKE-SECRET-VALUE" },\n  "permissions": {\n}';
    writeFileSync(file, broken);
    let error: unknown;
    try {
      planMerge(req({ file }));
    } catch (e) {
      error = e;
    }
    expect(error).toBeInstanceOf(MergeError);
    expect((error as Error).message).toMatch(/settings\.json is not valid JSON: .* at line 4/);
    expect((error as Error).message).not.toMatch(/FAKE-SECRET/);
    expect(readFileSync(file, "utf8")).toBe(broken);
  });

  it("keeps Windows line endings", () => {
    const file = join(dir(), "settings.json");
    writeFileSync(file, CLAUDE_SETTINGS.replace(/\n/g, "\r\n"));
    const text = merge(req({ file }));
    expect(text.split("\r\n").length).toBe(text.split("\n").length);
    expect(text).toContain('"mcp__fixture__search_items"\r\n');
  });

  it("refuses comments in Claude Code settings, which are plain JSON", () => {
    const file = join(dir(), "settings.json");
    writeFileSync(file, '{\n  // mine\n  "model": "opus"\n}\n');
    expect(() => planMerge(req({ file }))).toThrow(/not valid JSON/);
  });

  it("refuses a rules list that is not a list of strings", () => {
    const file = join(dir(), "settings.json");
    writeFileSync(file, JSON.stringify({ permissions: { allow: "mcp__fixture__get_item" } }));
    expect(() => planMerge(req({ file }))).toThrow(/permissions\.allow must be a list of strings/);
  });

  it("refuses a compiled snippet with rules it would not own", () => {
    const file = join(dir(), "settings.json");
    const snippet = JSON.stringify({ permissions: { allow: ["mcp__other__get_item"] } });
    expect(() => planMerge(req({ file, snippet }))).toThrow(/does not name server 'fixture'/);
  });
});

describe("writing", () => {
  it("writes atomically and keeps a .bak of the previous file", () => {
    const d = dir();
    const file = join(d, "settings.json");
    writeFileSync(file, CLAUDE_SETTINGS);
    const plan = planMerge(req({ file }));
    expect(applyMerge(plan)).toEqual({ written: true, backup: `${file}.bak` });
    expect(readFileSync(`${file}.bak`, "utf8")).toBe(CLAUDE_SETTINGS);
    expect(readdirSync(d).sort()).toEqual(["settings.json", "settings.json.bak"]);
  });

  it.skipIf(process.platform === "win32")("keeps the file mode and writes through symlinks", () => {
    const d = dir();
    const real = join(d, "dotfiles", "settings.json");
    mkdirSync(join(d, "dotfiles"));
    writeFileSync(real, CLAUDE_SETTINGS);
    chmodSync(real, 0o600);
    const link = join(d, "settings.json");
    symlinkSync(real, link);
    applyMerge(planMerge(req({ file: link })));
    expect(statSync(real).mode & 0o777).toBe(0o600);
    expect(readFileSync(real, "utf8")).toMatch(/mcp__fixture__get_item/);
    expect(readFileSync(link, "utf8")).toBe(readFileSync(real, "utf8"));
  });

  it("refuses to write when the file changed after the plan", () => {
    const file = join(dir(), "settings.json");
    writeFileSync(file, CLAUDE_SETTINGS);
    const plan = planMerge(req({ file }));
    writeFileSync(file, `${CLAUDE_SETTINGS}\n`);
    expect(() => applyMerge(plan)).toThrow(/changed after the diff was made/);
    expect(readFileSync(file, "utf8")).toBe(`${CLAUDE_SETTINGS}\n`);
  });
});

const CURSOR_CLI_CONFIG = `// Cursor CLI settings
{
  "version": 1,
  "permissions": {
    "allow": [
      "Shell(ls)", // listing is fine
      "Mcp(fixture:create_item)",
    ],
    "deny": [],
  },
  "editor": { "vimMode": true },
}
`;

describe("merge into Cursor files (JSONC)", () => {
  it("accepts comments and trailing commas in Cursor CLI config and keeps them", () => {
    const file = join(dir(), "cli.json");
    writeFileSync(file, CURSOR_CLI_CONFIG);
    const r = req({
      file,
      target: "cursor-cli",
      snippet: CURSOR_CLI["read-only"],
      known: all(CURSOR_CLI),
    });
    const text = merge(r);
    expect(text).toMatch(/^\/\/ Cursor CLI settings\n/);
    expect(text).toMatch(/"Shell\(ls\)", \/\/ listing is fine\n/);
    expect(text).toMatch(/"editor": \{ "vimMode": true \},\n/);
    expect(text).not.toMatch(/"Mcp\(fixture:create_item\)",\n\s*"Mcp\(fixture:get_item\)"/);
    expect(planMerge(r).changed).toBe(false);
  });

  it("maps ask to neither list when switching Cursor CLI profiles", () => {
    const file = join(dir(), "cli.json");
    writeFileSync(file, CURSOR_CLI_CONFIG);
    const base = { file, target: "cursor-cli", known: all(CURSOR_CLI) };
    merge(req({ ...base, snippet: CURSOR_CLI["read-only"] }));
    const plan = planMerge(req({ ...base, snippet: CURSOR_CLI.standard }));
    expect(plan.removed).toEqual([{ list: "deny", rule: "Mcp(fixture:create_item)" }]);
    expect(plan.added).toEqual([]);
  });

  it("reports a Cursor CLI wildcard rule", () => {
    const file = join(dir(), "cli.json");
    writeFileSync(file, JSON.stringify({ permissions: { allow: ["Mcp(fixture:*)", "Mcp(*:*)"] } }));
    const plan = planMerge(
      req({ file, target: "cursor-cli", snippet: CURSOR_CLI.standard, known: all(CURSOR_CLI) }),
    );
    expect(plan.conflicts.map((c) => [c.kind, c.rule])).toEqual([
      ["wildcard", "Mcp(fixture:*)"],
      ["wildcard", "Mcp(*:*)"],
    ]);
  });

  it("merges the Cursor IDE allowlist and reports a wildcard entry", () => {
    const file = join(dir(), "permissions.json");
    writeFileSync(file, '{\n  // mine\n  "mcpAllowlist": ["other:*", "fixture:*"]\n}\n');
    const plan = planMerge(
      req({ file, target: "cursor-ide", snippet: CURSOR_IDE.full, known: all(CURSOR_IDE) }),
    );
    expect(plan.conflicts.map((c) => c.rule)).toEqual(["fixture:*"]);
    expect(plan.after).toMatch(/^\{\n {2}\/\/ mine\n/);
    expect(JSON.parse(plan.after.replace("// mine", "")).mcpAllowlist).toEqual([
      "other:*",
      "fixture:*",
      "fixture:create_item",
      "fixture:get_item",
      "fixture:search_items",
    ]);
  });
});

const CODEX_CONFIG = `# Codex settings
model = "o3" # the default model

[mcp_servers.fixture]
command = "npx"   # keep this comment
args = ["-y", "@example/fixture-mcp"]

[mcp_servers.fixture.env]
FIXTURE_TOKEN = "FAKE-SECRET-VALUE"

[mcp_servers.other]
command = "other-mcp"
enabled_tools = ["get_item"]
`;

const codexReq = (file: string, profile: keyof typeof CODEX): MergeRequest =>
  req({ file, target: "codex", snippet: CODEX[profile], known: all(CODEX), label: "config.toml" });

describe("merge into Codex config (TOML)", () => {
  it("edits only the pack's keys in the server table, keeping comments and other tables", () => {
    const file = join(dir(), "config.toml");
    writeFileSync(file, CODEX_CONFIG);
    const text = merge(codexReq(file, "read-only"));
    expect(text).toBe(`# Codex settings
model = "o3" # the default model

[mcp_servers.fixture]
command = "npx"   # keep this comment
args = ["-y", "@example/fixture-mcp"]
enabled_tools = ["get_item", "search_items"]

[mcp_servers.fixture.env]
FIXTURE_TOKEN = "FAKE-SECRET-VALUE"

[mcp_servers.other]
command = "other-mcp"
enabled_tools = ["get_item"]
`);
  });

  it("is idempotent and switches profiles cleanly", () => {
    const file = join(dir(), "config.toml");
    writeFileSync(file, CODEX_CONFIG);
    merge(codexReq(file, "read-only"));
    expect(planMerge(codexReq(file, "read-only")).changed).toBe(false);

    const text = merge(codexReq(file, "standard"));
    const doc = parseToml(text);
    expect(doc.mcp_servers.fixture).toEqual({
      command: "npx",
      args: ["-y", "@example/fixture-mcp"],
      env: { FIXTURE_TOKEN: "FAKE-SECRET-VALUE" },
      disabled_tools: ["add_member", "delete_item"],
      default_tools_approval_mode: "approve",
      tools: { create_item: { approval_mode: "prompt" } },
    });
    expect(doc.mcp_servers.other).toEqual({ command: "other-mcp", enabled_tools: ["get_item"] });
    expect(text).toMatch(/command = "npx" {3}# keep this comment/);
    expect(planMerge(codexReq(file, "standard")).changed).toBe(false);

    const full = parseToml(merge(codexReq(file, "full")));
    expect(full.mcp_servers.fixture.disabled_tools).toBeUndefined();
    expect(full.mcp_servers.fixture.tools).toEqual({
      add_member: { approval_mode: "prompt" },
      delete_item: { approval_mode: "prompt" },
    });
  });

  it("appends the server table as sections when it is missing, and creates the file", () => {
    const file = join(dir(), ".codex", "config.toml");
    applyMerge(planMerge(codexReq(file, "standard")));
    const text = readFileSync(file, "utf8");
    expect(text).toBe(`[mcp_servers.fixture]
disabled_tools = ["add_member", "delete_item"]
default_tools_approval_mode = "approve"

[mcp_servers.fixture.tools.create_item]
approval_mode = "prompt"
`);
    const other = join(dir(), "config.toml");
    writeFileSync(other, 'model = "o3"\n');
    expect(merge(codexReq(other, "read-only"))).toBe(
      'model = "o3"\n\n[mcp_servers.fixture]\nenabled_tools = ["get_item", "search_items"]\n',
    );
  });

  it("keeps the user's entries for tools outside the pack and reports a leftover allowlist", () => {
    const file = join(dir(), "config.toml");
    writeFileSync(file, '[mcp_servers.fixture]\ncommand = "x"\nenabled_tools = ["custom_tool"]\n');
    const plan = planMerge(codexReq(file, "standard"));
    expect(parseToml(plan.after).mcp_servers.fixture.enabled_tools).toEqual(["custom_tool"]);
    expect(plan.conflicts.map((c) => c.kind)).toContain("allowlist");
  });

  it("reports a custom owned value and the dangerous approval policy", () => {
    const file = join(dir(), "config.toml");
    writeFileSync(
      file,
      'approval_policy = "never"\n[mcp_servers.fixture]\ndefault_tools_approval_mode = "custom"\n',
    );
    const plan = planMerge(codexReq(file, "standard"));
    expect(plan.conflicts.map((c) => c.kind).sort()).toEqual(["custom-value", "dangerous-mode"]);
    expect(parseToml(plan.after).mcp_servers.fixture.default_tools_approval_mode).toBe("custom");
  });

  it("refuses invalid TOML and reports the line without quoting the file", () => {
    const file = join(dir(), "config.toml");
    const broken = 'model = "o3"\nkey = "FAKE-SECRET-VALUE\n';
    writeFileSync(file, broken);
    let message = "";
    try {
      planMerge(codexReq(file, "read-only"));
    } catch (e) {
      message = (e as Error).message;
    }
    expect(message).toMatch(/config\.toml is not valid TOML \(line 2\); fix it first/);
    expect(message).not.toMatch(/FAKE-SECRET/);
    expect(readFileSync(file, "utf8")).toBe(broken);
  });
});

describe("diff helper", () => {
  it("produces a unified diff and colours it", () => {
    const d = unifiedDiff("a.json", '{\n  "a": 1\n}\n', '{\n  "a": 2\n}\n');
    expect(d).toBe('--- a/a.json\n+++ b/a.json\n@@ -1,3 +1,3 @@\n {\n-  "a": 1\n+  "a": 2\n }\n');
    expect(colorDiff(d)).toContain('\u001b[32m+  "a": 2\u001b[0m');
    expect(unifiedDiff("a.json", "x\n", "x\n")).toBe("");
  });
});

describe("merge dialects config", () => {
  it("defines every agent target", () => {
    expect(Object.keys(loadDialects()).sort()).toEqual([
      "claude-code",
      "codex",
      "cursor-cli",
      "cursor-ide",
    ]);
  });

  it("rejects a malformed entry", () => {
    expect(() => parseDialect("x", { format: "yaml", rule: "{tool}", lists: {} })).toThrow(
      /targets\.x: format must be json or toml/,
    );
    expect(() => parseDialect("x", { format: "json", rule: "nope", lists: {} })).toThrow(
      /rule must be a string containing \{tool\}/,
    );
  });
});

const aliasSnippet = (): string =>
  CLAUDE["read-only"].replaceAll("mcp__fixture__", "mcp__work-fixture__");
