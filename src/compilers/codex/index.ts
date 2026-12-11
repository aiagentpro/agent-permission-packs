// SPDX-License-Identifier: MIT
// SPDX-FileCopyrightText: 2026 The agent-permission-packs Authors

import { parse as parseToml } from "smol-toml";
import type { Decision } from "../../core/model.js";
import type { TargetSpec } from "../../core/targets.js";
import { serverNameOf, toolsByDecision, withHeader } from "../common.js";
import type { Compiler } from "../types.js";

/** Approval mode values pinned in targets.yaml (codex.approval_modes). */
interface ApprovalModes {
  allow: string;
  ask: string;
}

const modesOf = (spec: TargetSpec): ApprovalModes => {
  const m = spec.approval_modes as ApprovalModes | undefined;
  if (!m?.allow || !m?.ask)
    throw new Error("targets.yaml: codex.approval_modes.allow and .ask must be set");
  return m;
};

const bareKey = (k: string): string => (/^[A-Za-z0-9_-]+$/.test(k) ? k : JSON.stringify(k));
const list = (xs: string[]): string =>
  xs.length === 0 ? "[]" : `[\n${xs.map((x) => `  ${JSON.stringify(x)},`).join("\n")}\n]`;

interface CodexServer {
  enabled_tools?: string[];
  disabled_tools?: string[];
  default_tools_approval_mode?: string;
  tools?: Record<string, { approval_mode?: string }>;
}

export const codex: Compiler = {
  id: "codex",
  kind: "agent",
  mode: "per-profile",
  argSupport: "none",
  compile(pack, profile, opts, spec) {
    const modes = modesOf(spec);
    const server = serverNameOf(pack, opts);
    const by = toolsByDecision(pack, profile);
    const enabled = [...by.allow, ...by.ask].sort();
    const table = `mcp_servers.${bareKey(server)}`;
    const lines = [
      `[${table}]`,
      "# Only these tools are exposed; tools the server adds later stay disabled.",
      `enabled_tools = ${list(enabled)}`,
      `disabled_tools = ${list(by.deny)}`,
      `default_tools_approval_mode = ${JSON.stringify(modes.ask)}`,
    ];
    const perTool: [string, Decision][] = [
      ...by.allow.map((t) => [t, "allow"] as [string, Decision]),
      ...by.ask.map((t) => [t, "ask"] as [string, Decision]),
    ].sort((a, b) => a[0].localeCompare(b[0]));
    for (const [tool, d] of perTool) {
      lines.push(
        "",
        `[${table}.tools.${bareKey(tool)}]`,
        `approval_mode = ${JSON.stringify(d === "allow" ? modes.allow : modes.ask)}`,
      );
    }
    const warnings =
      pack.constraints && Object.keys(pack.constraints).length
        ? ["argument constraints need a gateway; Codex tool settings cannot inspect arguments"]
        : [];
    return {
      filename: spec.files.out.replace("{profile}", profile),
      content: withHeader(pack, spec, lines.join("\n"), profile),
      warnings,
    };
  },
  async evaluate(file, call) {
    const doc = parseToml(file.content) as { mcp_servers?: Record<string, CodexServer> };
    const s = doc.mcp_servers?.[call.serverName];
    if (!s) return "ask";
    if (s.disabled_tools?.includes(call.tool)) return "deny"; // applied after enabled_tools
    if (s.enabled_tools && !s.enabled_tools.includes(call.tool)) return "deny";
    const mode = s.tools?.[call.tool]?.approval_mode ?? s.default_tools_approval_mode;
    return mode === "auto" ? "allow" : "ask";
  },
};
