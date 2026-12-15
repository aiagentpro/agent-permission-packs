// SPDX-License-Identifier: MIT
// SPDX-FileCopyrightText: 2026 The agent-permission-packs Authors

import { cpSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { parse as parseToml } from "smol-toml";
import { afterAll, describe, expect, it } from "vitest";
import { run, tempDir } from "../__fixtures__/io.js";
import { EXIT } from "../exit-codes.js";

const temps: string[] = [];
afterAll(() => {
  for (const t of temps) rmSync(t, { recursive: true, force: true });
});

/** A project folder, a fake home, and a packs folder holding a verified copy of the fixture pack. */
const setup = () => {
  const root = tempDir("aap-add-");
  temps.push(root);
  const project = join(root, "project");
  const home = join(root, "home");
  const packs = join(root, "packs");
  mkdirSync(project, { recursive: true });
  mkdirSync(home, { recursive: true });
  cpSync("src/compilers/__fixtures__/fixture", join(packs, "mcp", "fixture"), { recursive: true });
  writeFileSync(
    join(packs, "mcp", "fixture", "tests.yaml"),
    "cases:\n  - { profile: read-only, tool: get_item, expect: allow }\n",
  );
  cpSync("src/compilers/__fixtures__/draft", join(packs, "mcp", "draft"), { recursive: true });
  writeFileSync(
    join(packs, "mcp", "draft", "tests.yaml"),
    "cases:\n  - { profile: read-only, tool: list_things, expect: allow }\n",
  );
  const io = { cwd: project, env: { HOME: home, USERPROFILE: home }, platform: process.platform };
  const add = (...args: string[]) => run(["add", ...args, "--packs-dir", packs], io);
  return { project, home, packs, add, io };
};

describe("add", () => {
  it("writes Claude Code project settings and keeps unrelated keys", async () => {
    const t = setup();
    mkdirSync(join(t.project, ".claude"));
    writeFileSync(
      join(t.project, ".claude/settings.json"),
      '{\n  "model": "opus",\n  "permissions": { "allow": ["Bash(npm test)"] }\n}\n',
    );
    const r = await t.add("fixture", "--profile", "read-only", "--target", "claude-code", "--yes");
    expect(r.code).toBe(EXIT.ok);
    const s = JSON.parse(readFileSync(join(t.project, ".claude/settings.json"), "utf8"));
    expect(s.model).toBe("opus");
    expect(s.permissions.allow).toEqual(
      expect.arrayContaining(["Bash(npm test)", "mcp__fixture__get_item"]),
    );
    expect(s.permissions.deny).toContain("mcp__fixture__delete_item");
    expect(existsSync(join(t.project, ".claude/settings.json.bak"))).toBe(true);
    expect(r.stdout).toMatch(/workspace trust/);
  });

  it("shows a diff first and writes nothing on --dry-run", async () => {
    const t = setup();
    const r = await t.add(
      "fixture",
      "--profile",
      "standard",
      "--target",
      "cursor-cli",
      "--dry-run",
    );
    expect(r.code).toBe(EXIT.ok);
    expect(r.stdout).toMatch(/\+\+\+ b\/\.cursor\/cli\.json/);
    expect(r.stdout).toMatch(/\+\s+"Mcp\(fixture:get_item\)"/);
    expect(existsSync(join(t.project, ".cursor/cli.json"))).toBe(false);
    expect(r.stdout).toMatch(/allows 2, asks about 3 and denies 3 of 8 tools/);
    expect(r.stdout).not.toMatch(/most of this server is blocked/);
  });

  it("points to full when standard blocks most of the server", async () => {
    const t = setup();
    const file = join(t.packs, "mcp", "fixture", "pack.yaml");
    writeFileSync(
      file,
      readFileSync(file, "utf8").replace(
        "create_item: { class: write }",
        "create_item: { class: destructive }",
      ),
    );
    const r = await t.add("fixture", "--profile", "standard", "--target", "codex", "--dry-run");
    expect(r.code).toBe(EXIT.ok);
    expect(r.stdout).toMatch(/denies 4 of 8 tools/);
    expect(r.stdout).not.toMatch(/most of this server is blocked/);
    writeFileSync(
      file,
      readFileSync(file, "utf8").replace(
        "update_item: { class: write }",
        "update_item: { class: destructive }",
      ),
    );
    const r2 = await t.add("fixture", "--profile", "standard", "--target", "codex", "--dry-run");
    expect(r2.stdout).toMatch(/denies 5 of 8 tools, so most of this server is blocked/);
    expect(r2.stdout).toMatch(/--profile full/);
  });

  it("leaves files untouched when the user declines", async () => {
    const t = setup();
    const r = await run(
      ["add", "fixture", "--profile", "full", "--target", "claude-code", "--packs-dir", t.packs],
      {
        ...t.io,
        confirm: async () => false,
      },
    );
    expect(r.code).toBe(EXIT.declined);
    expect(existsSync(join(t.project, ".claude/settings.json"))).toBe(false);
  });

  it("needs --yes when there is no terminal to ask", async () => {
    const t = setup();
    const r = await t.add("fixture", "--profile", "full", "--target", "claude-code");
    expect(r.code).toBe(EXIT.declined);
    expect(r.stderr).toMatch(/pass --yes/);
  });

  it("is idempotent", async () => {
    const t = setup();
    await t.add("fixture", "--profile", "read-only", "--target", "codex", "--yes");
    const first = readFileSync(join(t.project, ".codex/config.toml"), "utf8");
    const again = await t.add("fixture", "--profile", "read-only", "--target", "codex", "--yes");
    expect(again.stdout).toMatch(/already up to date/);
    expect(readFileSync(join(t.project, ".codex/config.toml"), "utf8")).toBe(first);
  });

  it("switches profile by replacing only this pack's rules", async () => {
    const t = setup();
    await t.add("fixture", "--profile", "read-only", "--target", "claude-code", "--yes");
    await t.add("fixture", "--profile", "full", "--target", "claude-code", "--yes");
    const p = JSON.parse(
      readFileSync(join(t.project, ".claude/settings.json"), "utf8"),
    ).permissions;
    expect(p.allow).toContain("mcp__fixture__create_item");
    expect(p.deny ?? []).not.toContain("mcp__fixture__create_item");
    expect(p.ask).toContain("mcp__fixture__delete_item");
  });

  it("keys rules to the --as alias, and writes the user scope under the home folder", async () => {
    const t = setup();
    const r = await t.add(
      "fixture",
      "--profile",
      "read-only",
      "--target",
      "codex",
      "--as",
      "work-tracker",
      "--scope",
      "user",
      "--yes",
    );
    expect(r.code).toBe(EXIT.ok);
    const doc = parseToml(readFileSync(join(t.home, ".codex/config.toml"), "utf8")) as {
      mcp_servers: Record<string, unknown>;
    };
    expect(Object.keys(doc.mcp_servers)).toEqual(["work-tracker"]);
  });

  it("writes the user scope into the folder CODEX_HOME names", async () => {
    const t = setup();
    const moved = join(t.home, "elsewhere");
    mkdirSync(moved);
    const r = await run(
      [
        "add",
        "fixture",
        "--profile",
        "read-only",
        "--target",
        "codex",
        "--scope",
        "user",
        "--yes",
        "--packs-dir",
        t.packs,
      ],
      { ...t.io, env: { ...t.io.env, CODEX_HOME: moved } },
    );
    expect(r.code).toBe(EXIT.ok);
    expect(existsSync(join(moved, "config.toml"))).toBe(true);
    expect(existsSync(join(t.home, ".codex/config.toml"))).toBe(false);
  });

  it("refuses draft packs unless --allow-draft is passed", async () => {
    const t = setup();
    const refused = await t.add(
      "draft",
      "--profile",
      "read-only",
      "--target",
      "claude-code",
      "--yes",
    );
    expect(refused.code).toBe(EXIT.validation);
    expect(refused.stderr).toMatch(/DRAFT pack/);
    const allowed = await t.add(
      "draft",
      "--profile",
      "read-only",
      "--target",
      "claude-code",
      "--yes",
      "--allow-draft",
    );
    expect(allowed.code).toBe(EXIT.ok);
    expect(allowed.stdout).toMatch(/DRAFT: not human-verified/);
  });

  it("prints the snippet for pasting by hand without touching files", async () => {
    const t = setup();
    const r = await t.add("fixture", "--profile", "read-only", "--target", "cursor-ide", "--print");
    expect(r.stdout).toMatch(/fixture:get_item/);
    expect(existsSync(join(t.project, ".cursor/permissions.json"))).toBe(false);
  });

  it("applies --target all only to agents with a settings file present", async () => {
    const t = setup();
    mkdirSync(join(t.project, ".cursor"));
    writeFileSync(join(t.project, ".cursor/cli.json"), "{}\n");
    const r = await t.add("fixture", "--profile", "read-only", "--target", "all", "--yes");
    expect(r.code).toBe(EXIT.ok);
    expect(existsSync(join(t.project, ".cursor/cli.json.bak"))).toBe(true);
    expect(existsSync(join(t.project, ".claude/settings.json"))).toBe(false);
  });

  it("rejects bad arguments with usage errors", async () => {
    const t = setup();
    expect((await t.add("fixture", "--profile", "admin", "--target", "codex")).code).toBe(
      EXIT.usage,
    );
    expect((await t.add("fixture", "--profile", "full", "--target", "cedar")).code).toBe(
      EXIT.usage,
    );
    expect((await t.add("nope", "--profile", "full", "--target", "codex")).code).toBe(EXIT.usage);
  });

  it("detects the alias from the user's MCP config", async () => {
    const t = setup();
    writeFileSync(
      join(t.project, ".mcp.json"),
      JSON.stringify({
        mcpServers: { "my-fixture": { command: "npx", args: ["-y", "@example/fixture-mcp"] } },
      }),
    );
    const r = await t.add(
      "fixture",
      "--profile",
      "read-only",
      "--target",
      "claude-code",
      "--dry-run",
    );
    expect(r.stdout).toMatch(/server name 'my-fixture'/);
    expect(r.stdout).toMatch(/mcp__my-fixture__get_item/);
  });
});
