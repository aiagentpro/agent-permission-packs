// SPDX-License-Identifier: MIT
// SPDX-FileCopyrightText: 2026 The agent-permission-packs Authors

import { execFileSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import type { Table } from "../../src/hook/table.js";
import { PLUGIN_DIR, buildPlugin } from "./plugin.js";

const root = join(import.meta.dirname, "..", "..");
const read = (rel: string) => readFileSync(join(root, rel), "utf8");
const json = <T>(rel: string) => JSON.parse(read(rel)) as T;
const version = json<{ version: string }>("package.json").version;
const table = json<Table>(`${PLUGIN_DIR}/hook/packs.json`);

/** Run the committed bundle the way an agent does: event on stdin, HOME pointing at a temp folder. */
const runBundle = (kind: string, event: object, home: string): string =>
  execFileSync(process.execPath, [join(root, PLUGIN_DIR, "hook", "aap-hook.mjs"), kind], {
    input: JSON.stringify(event),
    env: { PATH: process.env.PATH ?? "", HOME: home, USERPROFILE: home, AAP_PROFILE: "standard" },
    encoding: "utf8",
  });

describe("plugin", () => {
  it("has a decision table and hook bundle that match the packs and src/hook", async () => {
    expect((await buildPlugin(root, true)).stale).toEqual([]);
  }, 60_000);

  it("carries the package version in every manifest", () => {
    expect(table.version).toBe(version);
    expect(json<{ version: string }>(`${PLUGIN_DIR}/.claude-plugin/plugin.json`).version).toBe(
      version,
    );
    expect(json<{ version: string }>(`${PLUGIN_DIR}/plugin.json`).version).toBe(version);
    const market = json<{ plugins: { name: string; version: string; source: string }[] }>(
      ".claude-plugin/marketplace.json",
    );
    expect(market.plugins[0]).toMatchObject({ name: "agent-permission-packs", version });
  });

  it("points both marketplaces at the plugin folder", () => {
    const claude = json<{ plugins: { source: string }[] }>(".claude-plugin/marketplace.json");
    const codex = json<{ plugins: { source: { path: string } }[] }>(
      ".agents/plugins/marketplace.json",
    );
    expect(claude.plugins[0]?.source).toBe(`./${PLUGIN_DIR}`);
    expect(codex.plugins[0]?.source.path).toBe(`./${PLUGIN_DIR}`);
  });

  it("wires each agent's hook file to the bundle, with the right hook kinds", () => {
    const claude = read(`${PLUGIN_DIR}/hooks/claude-code.json`);
    const codex = read(`${PLUGIN_DIR}/hooks/codex.json`);
    expect(claude).toContain('${CLAUDE_PLUGIN_ROOT}/hook/aap-hook.mjs\\" claude-code');
    expect(codex).toContain('${PLUGIN_ROOT}/hook/aap-hook.mjs\\" codex-pre');
    expect(codex).toContain('${PLUGIN_ROOT}/hook/aap-hook.mjs\\" codex-permission');
    // Neither file may be the default hooks/hooks.json, or each agent would load the other's hooks.
    expect(existsSync(join(root, PLUGIN_DIR, "hooks", "hooks.json"))).toBe(false);
  });

  it("decides a real pack's tools when run as a bundle, and stays silent for anything else", () => {
    const pack = table.packs.find(
      (p) =>
        p.status === "verified" &&
        p.distributions.some((d) => d.type === "npm") &&
        Object.values(p.tools).some((l) => l[1] === "d") &&
        Object.values(p.tools).some((l) => l[1] === "a"),
    );
    if (!pack) throw new Error("no verified npm pack with allowed and blocked tools");
    const npm = pack.distributions.find((d) => d.type === "npm")?.package as string;
    const allowed = Object.keys(pack.tools).find((t) => pack.tools[t]?.[1] === "a") as string;
    const blocked = Object.keys(pack.tools).find((t) => pack.tools[t]?.[1] === "d") as string;

    const home = mkdtempSync(join(tmpdir(), "aap-plugin-home-"));
    const cwd = mkdtempSync(join(tmpdir(), "aap-plugin-proj-"));
    writeFileSync(
      join(cwd, ".mcp.json"),
      JSON.stringify({ mcpServers: { srv: { command: "npx", args: ["-y", npm] } } }),
    );
    const decision = (tool: string) => {
      const out = runBundle("claude-code", { tool_name: `mcp__srv__${tool}`, cwd }, home);
      return out ? JSON.parse(out).hookSpecificOutput.permissionDecision : undefined;
    };
    expect(decision(allowed)).toBe("allow");
    expect(decision(blocked)).toBe("deny");
    expect(runBundle("claude-code", { tool_name: "Bash", cwd }, home)).toBe("");
  });

  it("never blocks the agent when the event is not valid JSON", () => {
    const home = mkdtempSync(join(tmpdir(), "aap-plugin-home-"));
    expect(() =>
      execFileSync(
        process.execPath,
        [join(root, PLUGIN_DIR, "hook", "aap-hook.mjs"), "claude-code"],
        {
          input: "not json",
          env: { PATH: process.env.PATH ?? "", HOME: home },
          stdio: ["pipe", "pipe", "pipe"],
        },
      ),
    ).not.toThrow();
  });
});
