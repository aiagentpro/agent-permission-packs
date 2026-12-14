// SPDX-License-Identifier: MIT
// SPDX-FileCopyrightText: 2026 The agent-permission-packs Authors

import { execFileSync, spawn } from "node:child_process";
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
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
    expect(json<{ version: string }>(`${PLUGIN_DIR}/.codex-plugin/plugin.json`).version).toBe(
      version,
    );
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

  it("declares the Codex hooks and skills where Codex reads them", () => {
    // Codex reads only .codex-plugin/plugin.json; a manifest anywhere else installs the plugin
    // without its hooks, so nothing is ever checked.
    expect(existsSync(join(root, PLUGIN_DIR, "plugin.json"))).toBe(false);
    const codex = json<{ name: string; hooks: string; skills: string }>(
      `${PLUGIN_DIR}/.codex-plugin/plugin.json`,
    );
    expect(codex.name).toBe("agent-permission-packs");
    expect(codex.hooks).toBe("./hooks/codex.json");
    expect(existsSync(join(root, PLUGIN_DIR, codex.hooks))).toBe(true);
    expect(existsSync(join(root, PLUGIN_DIR, codex.skills))).toBe(true);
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

  // A real install: Codex itself reports which hooks it loaded. Runs where the codex CLI is
  // installed (a maintainer machine); skipped elsewhere.
  const hasCodex = (() => {
    try {
      execFileSync("codex", ["--version"], { stdio: "ignore" });
      return true;
    } catch {
      return false;
    }
  })();
  it.skipIf(!hasCodex)(
    "installs into Codex from the marketplace with both hooks loaded",
    async () => {
      const market = mkdtempSync(join(tmpdir(), "aap-codex-market-"));
      mkdirSync(join(market, ".agents", "plugins"), { recursive: true });
      cpSync(
        join(root, ".agents/plugins/marketplace.json"),
        join(market, ".agents/plugins/marketplace.json"),
      );
      cpSync(join(root, PLUGIN_DIR), join(market, PLUGIN_DIR), { recursive: true });
      const home = mkdtempSync(join(tmpdir(), "aap-codex-home-"));
      const env = { ...process.env, CODEX_HOME: home };
      execFileSync("codex", ["plugin", "marketplace", "add", market], { env, stdio: "ignore" });
      execFileSync("codex", ["plugin", "add", "agent-permission-packs@agent-permission-packs"], {
        env,
        stdio: "ignore",
      });
      const requests = [
        { id: 1, method: "initialize", params: { clientInfo: { name: "aap-test", version: "0" } } },
        { method: "initialized" },
        { id: 2, method: "hooks/list", params: { cwds: [market] } },
      ];
      // app-server stops when stdin closes, so keep it open until the hooks/list reply arrives.
      const reply = await new Promise<{ result?: { data: { hooks: object[] }[] } }>(
        (resolve, reject) => {
          const child = spawn("codex", ["app-server"], { env });
          const timer = setTimeout(() => {
            child.kill();
            reject(new Error("codex app-server did not answer hooks/list"));
          }, 60_000);
          let buffer = "";
          child.stdout.on("data", (chunk: Buffer) => {
            buffer += chunk.toString();
            for (const line of buffer.split("\n").slice(0, -1)) {
              const msg = JSON.parse(line) as { id?: number };
              if (msg.id === 2) {
                clearTimeout(timer);
                child.stdin.end();
                child.kill();
                resolve(msg as { result?: { data: { hooks: object[] }[] } });
              }
            }
            buffer = buffer.slice(buffer.lastIndexOf("\n") + 1);
          });
          for (const r of requests)
            child.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", ...r })}\n`);
        },
      );
      const hooks = (reply?.result?.data[0]?.hooks ?? []) as {
        pluginId: string;
        eventName: string;
        command: string;
        matcher: string;
      }[];
      const ours = hooks.filter(
        (h) => h.pluginId === "agent-permission-packs@agent-permission-packs",
      );
      expect(ours.map((h) => h.eventName).sort()).toEqual(["permissionRequest", "preToolUse"]);
      for (const h of ours) {
        expect(h.matcher).toBe("^mcp__.*");
        expect(h.command).toMatch(/aap-hook\.mjs" codex-(pre|permission)$/);
        // ${PLUGIN_ROOT} was expanded to the installed copy, so the bundle is really there.
        const bundle = h.command.match(/node "(.+)" /)?.[1] as string;
        expect(existsSync(bundle)).toBe(true);
      }
    },
    90_000,
  );
});
