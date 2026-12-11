// SPDX-License-Identifier: MIT
// SPDX-FileCopyrightText: 2026 The agent-permission-packs Authors

import { serverNameOf, stableJson, toolsByDecision } from "../common.js";
import type { Compiler } from "../types.js";

export const cursorRule = (server: string, tool: string): string => `Mcp(${server}:${tool})`;

interface CursorCliConfig {
  permissions?: { allow?: string[]; deny?: string[] };
}

const glob = (p: string, v: string) =>
  new RegExp(
    `^${p
      .split("*")
      .map((s) => s.replace(/[.+?^${}()|[\]\\]/g, "\\$&"))
      .join(".*")}$`,
  ).test(v);

const matches = (rule: string, server: string, tool: string): boolean => {
  const m = /^Mcp\(([^:]+):(.+)\)$/.exec(rule);
  return !!m && glob(m[1] ?? "", server) && glob(m[2] ?? "", tool);
};

export const cursorCli: Compiler = {
  id: "cursor-cli",
  kind: "agent",
  mode: "per-profile",
  argSupport: "none",
  compile(pack, profile, opts, spec) {
    const server = serverNameOf(pack, opts);
    const by = toolsByDecision(pack, profile);
    const warnings: string[] = [];
    if (pack.constraints && Object.keys(pack.constraints).length) {
      warnings.push(
        "argument constraints need a gateway; Cursor CLI rules cannot inspect arguments",
      );
    }
    // Ask tools go in neither list, so Cursor CLI prompts for them.
    const config: CursorCliConfig = {
      permissions: {
        allow: by.allow.map((t) => cursorRule(server, t)),
        deny: by.deny.map((t) => cursorRule(server, t)),
      },
    };
    return {
      filename: spec.files.out.replace("{profile}", profile),
      content: stableJson(config),
      warnings,
    };
  },
  async evaluate(file, call) {
    const p = (JSON.parse(file.content) as CursorCliConfig).permissions ?? {};
    if ((p.deny ?? []).some((r) => matches(r, call.serverName, call.tool))) return "deny"; // deny wins
    if ((p.allow ?? []).some((r) => matches(r, call.serverName, call.tool))) return "allow";
    return "ask";
  },
};
