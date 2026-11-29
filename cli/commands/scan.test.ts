// SPDX-License-Identifier: MIT
// SPDX-FileCopyrightText: 2026 The awesome-agent-permissions Authors

import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { stringify } from "yaml";
import { fakeIo, run, tempDir } from "../__fixtures__/io.js";
import type { CommandContext } from "../command.js";
import { EXIT } from "../exit-codes.js";
import { CLAUDE, TOOLS, profilesOf } from "../merge/__fixtures__/snippets.js";
import type { ProfileRulesProvider } from "../scan/profiles.js";
import { loadScanConfig } from "../scan/sources.js";
import { formatScan, runScan, scan } from "./scan.js";

const temps: string[] = [];
afterAll(() => {
  for (const t of temps) rmSync(t, { recursive: true, force: true });
});
const mk = (prefix: string) => {
  const d = tempDir(prefix);
  temps.push(d);
  return d;
};
const write = (file: string, content: unknown) => {
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, typeof content === "string" ? content : JSON.stringify(content, null, 2));
};

// Every fake secret below must stay out of scan output, text and JSON.
const SECRETS = [
  "FAKE-SECRET-ENV-1",
  "FAKE-SECRET-QUERY-2",
  "FAKE-SECRET-HEADER-3",
  "FAKE-SECRET-ARG-4",
  "FAKE-SECRET-ENV-5",
  "FAKE-SECRET-ARG-6",
  "FAKE-SECRET-EMAIL-7",
  "FAKE-SECRET-HEADER-8",
  "FAKE-SECRET-BROKEN-9",
  "FAKE-SECRET-BEARER-10",
];

const tools = Object.fromEntries(
  TOOLS.map((t) => [
    t,
    {
      class:
        t.startsWith("get") || t.startsWith("search")
          ? "read"
          : t === "create_item"
            ? "write"
            : "destructive",
    },
  ]),
);

const packs = (): string => {
  const dir = mk("aap-scan-packs-");
  const pack = (id: string, distribution: object, status = "verified") =>
    write(
      join(dir, "mcp", id, "pack.yaml"),
      stringify({
        id,
        kind: "mcp",
        server: { distributions: [distribution] },
        status,
        ...(status === "verified" ? { verified_by: ["octocat"] } : {}),
        tools,
      }),
    );
  pack("fixture", { type: "npm", package: "@example/fixture-mcp", versions: ">=1.0.0 <2.0.0" });
  pack(
    "dockerpack",
    { type: "docker", image: "ghcr.io/example/docker-mcp", versions: ">=1.0.0" },
    "draft",
  );
  pack("remotepack", { type: "remote", url: "https://mcp.example.com/mcp" }, "draft");
  pack("pypipack", { type: "pypi", package: "mcp_server_example", versions: ">=0.1" });
  return dir;
};

/** A temp home and project with configs for every agent. */
const world = () => {
  const home = mk("aap-scan-home-");
  const project = mk("aap-scan-project-");
  write(join(project, ".mcp.json"), {
    mcpServers: {
      "work-fixture": {
        command: "npx",
        args: ["-y", "@example/fixture-mcp@1.2.0"],
        env: { FIXTURE_TOKEN: "FAKE-SECRET-ENV-1" },
      },
      fixture: { command: "npx", args: ["-y", "some-unrelated-server"] },
      "remote-thing": {
        type: "http",
        url: "https://MCP.example.com/mcp?api_key=FAKE-SECRET-QUERY-2",
        headers: { Authorization: "Bearer FAKE-SECRET-HEADER-3" },
      },
    },
  });
  const standard = CLAUDE.standard.replaceAll("mcp__fixture__", "mcp__work-fixture__");
  write(join(project, ".claude", "settings.json"), standard);
  write(
    join(project, ".codex", "config.toml"),
    [
      "# project codex config",
      "[mcp_servers.docker]",
      'command = "docker"',
      'args = ["run", "-i", "--rm", "-e", "TOKEN=FAKE-SECRET-ARG-4", "ghcr.io/example/docker-mcp:1.2"]',
      'env = { TOKEN = "FAKE-SECRET-ENV-5" }',
      'enabled_tools = ["get_item"]',
      "",
      "[mcp_servers.hosted]",
      'url = "https://elsewhere.example.org/mcp"',
      'bearer_token = "FAKE-SECRET-BEARER-10"',
      "",
    ].join("\n"),
  );
  write(join(home, ".claude.json"), {
    oauthAccount: { emailAddress: "FAKE-SECRET-EMAIL-7" },
    mcpServers: {
      py: { command: "uvx", args: ["mcp-server-example==0.2", "--token", "FAKE-SECRET-ARG-6"] },
    },
    projects: {
      [project]: {
        mcpServers: { "local-fixture": { command: "npx", args: ["@example/fixture-mcp"] } },
      },
      [join(home, "other-project")]: {
        mcpServers: { "other-proj": { command: "npx", args: ["@example/fixture-mcp"] } },
      },
    },
  });
  write(
    join(home, ".cursor", "mcp.json"),
    `{
  // my servers
  "mcpServers": {
    "cursor-remote": {
      "url": "https://mcp.example.com/mcp/",
      "headers": { "Authorization": "Bearer FAKE-SECRET-HEADER-8" },
    },
  },
}
`,
  );
  write(join(home, ".cursor", "permissions.json"), { mcpAllowlist: ["cursor-remote:get_item"] });
  return { home, project, packsDir: packs() };
};

const env = (home: string) => ({ HOME: home, USERPROFILE: home });

const runIn = (w: ReturnType<typeof world>, ...args: string[]) =>
  run(["scan", "--packs-dir", w.packsDir, ...args], { cwd: w.project, env: env(w.home) });

/** Hand-written Claude Code rules standing in for the compiler. */
const claudeProvider: ProfileRulesProvider = (_pack, target, server) =>
  target === "claude-code"
    ? profilesOf(CLAUDE).map((p) => ({
        ...p,
        snippet: p.snippet.replaceAll("mcp__fixture__", `mcp__${server}__`),
      }))
    : undefined;

const ctxFor = (w: ReturnType<typeof world>, values: CommandContext["values"] = {}) => {
  const io = fakeIo({ cwd: w.project, env: env(w.home) });
  return { io, ctx: { io, values, positionals: [], json: false, packsDir: w.packsDir } };
};

describe("scan", () => {
  it("finds servers in every agent's config files and matches them to packs", async () => {
    const w = world();
    const { ctx } = ctxFor(w);
    const r = scan(ctx, claudeProvider);
    const byName = Object.fromEntries(r.servers.map((s) => [s.name, s]));
    expect(Object.keys(byName).sort()).toEqual([
      "cursor-remote",
      "docker",
      "fixture",
      "hosted",
      "local-fixture",
      "py",
      "remote-thing",
      "work-fixture",
    ]);
    expect(byName["work-fixture"]?.pack).toEqual({ id: "fixture", status: "verified" });
    expect(byName["local-fixture"]?.pack?.id).toBe("fixture");
    expect(byName["local-fixture"]?.source).toBe("~/.claude.json (this project)");
    expect(byName.docker?.pack?.id).toBe("dockerpack");
    expect(byName["remote-thing"]?.pack?.id).toBe("remotepack");
    expect(byName["cursor-remote"]?.pack?.id).toBe("remotepack");
    expect(byName.py?.pack?.id).toBe("pypipack");
    expect(byName.hosted?.pack).toBeNull();
  });

  it("never matches by the user's alias", () => {
    const w = world();
    const r = scan(ctxFor(w).ctx, claudeProvider);
    expect(r.servers.find((s) => s.name === "fixture")?.pack).toBeNull();
  });

  it("reads only this project's entry from ~/.claude.json", () => {
    const w = world();
    const names = scan(ctxFor(w).ctx, claudeProvider).servers.map((s) => s.name);
    expect(names).not.toContain("other-proj");
  });

  it("reports the state per target: matches profile, no rules, custom", () => {
    const w = world();
    const r = scan(ctxFor(w).ctx, claudeProvider);
    const s = (n: string) => r.servers.find((x) => x.name === n);
    expect(s("work-fixture")?.targets).toEqual([
      { target: "claude-code", state: "profile", profile: "standard" },
    ]);
    expect(s("work-fixture")?.covered).toBe(true);
    expect(s("work-fixture")?.add).toBeNull();
    expect(s("remote-thing")?.targets).toEqual([{ target: "claude-code", state: "no-rules" }]);
    expect(s("cursor-remote")?.targets).toEqual([
      { target: "cursor-cli", state: "no-rules" },
      { target: "cursor-ide", state: "unknown" },
    ]);
    // Codex has rules but no compiled profiles here.
    expect(s("docker")?.targets).toEqual([{ target: "codex", state: "unknown" }]);
  });

  it("reports custom rules", () => {
    const w = world();
    write(join(w.project, ".claude", "settings.json"), {
      permissions: { allow: ["mcp__work-fixture__delete_item"] },
    });
    const r = scan(ctxFor(w).ctx, claudeProvider);
    expect(r.servers.find((x) => x.name === "work-fixture")?.targets).toEqual([
      { target: "claude-code", state: "custom" },
    ]);
  });

  it("suggests a ready-to-run add command with --as, scope and --allow-draft for drafts", () => {
    const w = world();
    const r = scan(ctxFor(w).ctx, claudeProvider);
    const s = (n: string) => r.servers.find((x) => x.name === n);
    expect(s("remote-thing")?.add).toBe(
      "npx awesome-agent-permissions add remotepack --profile read-only --target claude-code --scope project --as remote-thing --allow-draft",
    );
    expect(s("py")?.add).toBe(
      "npx awesome-agent-permissions add pypipack --profile read-only --target claude-code --scope user --as py",
    );
    // Cursor IDE only has a user file, so its fix uses the scope where its rules live.
    expect(s("cursor-remote")?.add).toMatch(/--target cursor-cli --scope user --as cursor-remote/);
    expect(s("hosted")?.add).toBeNull();
  });

  it("quotes an alias that is not shell-safe", () => {
    const w = world();
    write(join(w.project, ".mcp.json"), {
      mcpServers: { "my server's": { command: "npx", args: ["@example/fixture-mcp"] } },
    });
    const r = scan(ctxFor(w).ctx, claudeProvider);
    expect(r.servers[0]?.add).toMatch(/--as 'my server'\\''s'$/);
  });

  it("prints a readable report with a request link for unknown servers", async () => {
    const w = world();
    const text = formatScan(scan(ctxFor(w).ctx, claudeProvider));
    expect(text).toMatch(/^Found 8 MCP server\(s\)\./);
    expect(text).toMatch(
      /work-fixture {2}\(\.mcp\.json, claude-code project, stdio\)\n {2}pack: fixture \(verified\)\n {2}claude-code: matches profile standard\n/,
    );
    expect(text).toMatch(
      /fixture {2}\(\.mcp\.json, claude-code project, stdio\)\n {2}pack: none yet\. Request one: https:\/\/github\.com\/aiagentpro\/awesome-agent-permissions\/issues\/new/,
    );
    expect(text).toMatch(/ {2}fix: npx awesome-agent-permissions add remotepack/);
    expect(text).toMatch(/1 of 8 server\(s\) have a profile applied\.$/);
  });

  it("never prints env values, headers, tokens in args or URLs, in text or JSON", async () => {
    const w = world();
    write(join(w.home, ".codex", "config.toml"), 'x = "FAKE-SECRET-BROKEN-9\n');
    for (const args of [[], ["--json"], ["--strict"], ["--strict", "--json"]]) {
      const r = await runIn(w, ...args);
      const all = r.stdout + r.stderr;
      expect(all).toContain("work-fixture");
      for (const secret of SECRETS) expect(all).not.toContain(secret);
      expect(all).not.toMatch(/api_key|Bearer|FIXTURE_TOKEN|TOKEN=|elsewhere\.example/);
    }
  });

  it("warns about a file it cannot parse, without quoting it", async () => {
    const w = world();
    write(join(w.home, ".codex", "config.toml"), 'x = "FAKE-SECRET-BROKEN-9\n');
    const r = await runIn(w);
    expect(r.stdout).toMatch(
      /^warning: ~\/\.codex\/config\.toml is not valid TOML \(line 1\); skipped\n/,
    );
  });

  it("exits 0 by default and 2 with --strict when a server has no profile", async () => {
    const w = world();
    expect((await runIn(w)).code).toBe(EXIT.ok);
    expect((await runIn(w, "--strict")).code).toBe(EXIT.validation);
    const { ctx } = ctxFor(w, { strict: true });
    expect(await runScan(ctx, claudeProvider)).toBe(EXIT.validation);
  });

  it("exits 0 with --strict when every server has a profile", async () => {
    const home = mk("aap-scan-home-");
    const project = mk("aap-scan-project-");
    write(join(project, ".mcp.json"), {
      mcpServers: { gh: { command: "npx", args: ["@example/fixture-mcp"] } },
    });
    write(
      join(project, ".claude", "settings.local.json"),
      CLAUDE["read-only"].replaceAll("mcp__fixture__", "mcp__gh__"),
    );
    const io = fakeIo({ cwd: project, env: env(home) });
    const ctx = { io, values: { strict: true }, positionals: [], json: true, packsDir: packs() };
    expect(await runScan(ctx, claudeProvider)).toBe(EXIT.ok);
    expect(JSON.parse(io.out.join(""))).toMatchObject({
      ok: true,
      servers: [{ name: "gh", covered: true, add: null }],
    });
  });

  it("says so when there are no servers, and exits 0 even with --strict", async () => {
    const home = mk("aap-scan-home-");
    const project = mk("aap-scan-project-");
    const r = await run(["scan", "--strict"], { cwd: project, env: env(home) });
    expect(r.code).toBe(EXIT.ok);
    expect(r.stdout).toMatch(/No MCP servers found/);
  });

  it("emits a stable JSON report", async () => {
    const w = world();
    const r = await runIn(w, "--json");
    const data = JSON.parse(r.stdout);
    expect(Object.keys(data).sort()).toEqual(["ok", "requestPackUrl", "servers", "warnings"]);
    expect(data.servers.find((s: { name: string }) => s.name === "remote-thing")).toEqual({
      name: "remote-thing",
      source: ".mcp.json",
      agent: "claude-code",
      scope: "project",
      transport: "remote",
      pack: { id: "remotepack", status: "draft" },
      targets: [{ target: "claude-code", state: "no-rules" }],
      covered: false,
      add: "npx awesome-agent-permissions add remotepack --profile read-only --target claude-code --scope project --as remote-thing --allow-draft",
    });
  });

  it("reads the locations from config, not code", () => {
    const w = world();
    const config = loadScanConfig();
    expect(config.sources.map((s) => s.path)).toEqual(
      expect.arrayContaining([
        ".mcp.json",
        "~/.claude.json",
        ".claude/settings.json",
        "~/.claude/settings.json",
        ".codex/config.toml",
        "~/.codex/config.toml",
        ".cursor/mcp.json",
        "~/.cursor/mcp.json",
        ".cursor/cli.json",
        "~/.cursor/cli-config.json",
        "~/.cursor/permissions.json",
      ]),
    );
    const onlyMcpJson = {
      ...config,
      sources: config.sources.filter((s) => s.path === ".mcp.json"),
    };
    const r = scan(ctxFor(w).ctx, claudeProvider, onlyMcpJson);
    expect(r.servers.map((s) => s.name).sort()).toEqual([
      "fixture",
      "remote-thing",
      "work-fixture",
    ]);
  });
});
