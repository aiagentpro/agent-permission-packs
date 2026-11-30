// SPDX-License-Identifier: MIT
// SPDX-FileCopyrightText: 2026 The agent-permission-packs Authors

import type { Decision } from "../../core/model.js";
import { constraintArgs } from "../../core/model.js";
import { serverNameOf, stableJson, toolsByDecision } from "../common.js";
import type { Compiler } from "../types.js";

/** Claude Code turns characters outside [A-Za-z0-9_-] in server names into `_`. */
export const claudeServerName = (name: string): string => name.replace(/[^A-Za-z0-9_-]/g, "_");

export const claudeRule = (server: string, tool: string): string =>
  `mcp__${claudeServerName(server)}__${tool}`;

interface ClaudeSettings {
  permissions?: { allow?: string[]; ask?: string[]; deny?: string[] };
}

/** Does a Claude Code rule match this tool? Supports whole-server and trailing-glob forms. */
const ruleMatches = (rule: string, server: string, tool: string): boolean => {
  const s = `mcp__${claudeServerName(server)}`;
  if (rule.includes("(")) return false; // Claude Code skips MCP rules with parentheses.
  if (rule === s || rule === `${s}__*`) return true;
  if (rule === "mcp__*") return true;
  if (rule.startsWith(`${s}__`) && rule.endsWith("*"))
    return `${s}__${tool}`.startsWith(rule.slice(0, -1));
  return rule === `${s}__${tool}`;
};

export const claudeCode: Compiler = {
  id: "claude-code",
  kind: "agent",
  mode: "per-profile",
  argSupport: "none",
  compile(pack, profile, opts, spec) {
    const server = serverNameOf(pack, opts);
    const by = toolsByDecision(pack, profile);
    const warnings: string[] = [];
    if (claudeServerName(server) !== server) {
      warnings.push(
        `server name '${server}' is written as '${claudeServerName(server)}' in Claude Code rules`,
      );
    }
    for (const [tool, c] of Object.entries(pack.constraints ?? {})) {
      const args = constraintArgs(c).map(([a]) => a);
      warnings.push(
        `constraint on ${tool} (${args.join(", ")}) needs a gateway; Claude Code settings cannot inspect arguments`,
      );
    }
    const rules = (d: Decision) => by[d].map((t) => claudeRule(server, t));
    const settings: ClaudeSettings = {
      permissions: { allow: rules("allow"), ask: rules("ask"), deny: rules("deny") },
    };
    return {
      filename: spec.files.out.replace("{profile}", profile),
      content: stableJson(settings),
      warnings,
    };
  },
  async evaluate(file, call) {
    const p = (JSON.parse(file.content) as ClaudeSettings).permissions ?? {};
    // Documented order: deny, then ask, then allow; first match wins.
    for (const d of ["deny", "ask", "allow"] as const) {
      if ((p[d] ?? []).some((r) => ruleMatches(r, call.serverName, call.tool))) return d;
    }
    return "ask"; // No rule: Claude Code prompts (default permission mode).
  },
};
