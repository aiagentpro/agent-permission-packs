// SPDX-License-Identifier: MIT
// SPDX-FileCopyrightText: 2026 The agent-permission-packs Authors

import { parse as parseYaml, stringify } from "yaml";
import { type ArgRule, type Pack, type ProfileName, constraintArgs } from "../../core/model.js";
import type { TargetSpec } from "../../core/targets.js";
import { authorize } from "../cedar/engine.js";
import { serverNameOf, toolsByDecision, withHeader } from "../common.js";
import type { Compiler } from "../types.js";

/**
 * ToolHive Cedar authorizer config (type cedarv1). See src/compilers/toolhive/README.md.
 *   principal  Client::"<sub>"            (not constrained)
 *   action     Action::"call_tool"
 *   resource   Tool::"<tool>", child of MCP::"<workload name>"
 *   context    arg_<name> for each scalar argument
 * ToolHive has no approval step, so ask becomes deny. Each profile is its own config file.
 */
const str = (s: string): string => JSON.stringify(s);
const like = (pattern: string): string =>
  `"${pattern.replace(/\\/g, "\\\\").replace(/"/g, '\\"')}"`;

const argKey = (arg: string) => str(`arg_${arg}`);

/** True when the argument meets the rule. A missing argument never does. */
const holds = (arg: string, rule: ArgRule): string | undefined => {
  const v = `context[${argKey(arg)}]`;
  const parts: string[] = [];
  if (rule.in) parts.push(`(${rule.in.map((p) => `${v} like ${like(p)}`).join(" || ")})`);
  if (rule.not_in) parts.push(`!(${rule.not_in.map((p) => `${v} like ${like(p)}`).join(" || ")})`);
  if (!parts.length) return undefined;
  return `context has ${argKey(arg)} && ${parts.join(" && ")}`;
};

export const compileToolHive = (
  pack: Pack,
  profile: ProfileName,
  server: string,
): { policies: string[]; entities: unknown[]; warnings: string[] } => {
  const warnings: string[] = [];
  const inServer = `resource in MCP::${str(server)}`;
  const tools = (xs: string[]) => `[${xs.map((t) => `Tool::${str(t)}`).join(", ")}]`;
  const by = toolsByDecision(pack, profile);
  if (by.ask.length)
    warnings.push(
      `ToolHive has no approval step: ${by.ask.length} tool(s) that ask in ${profile} are denied`,
    );

  const plain: string[] = [];
  const policies: string[] = [];
  for (const tool of by.allow) {
    const c = pack.constraints?.[tool];
    const conds: string[] = [];
    for (const [arg, rule] of c ? constraintArgs(c) : []) {
      if (rule.matches !== undefined)
        warnings.push(
          `constraint ${tool}.${arg} uses a regular expression, which Cedar cannot express; it is skipped`,
        );
      const h = holds(arg, rule);
      if (h) conds.push(`(${h})`);
    }
    if (!conds.length) {
      plain.push(tool);
      continue;
    }
    // Constrained tools are allowed only with good arguments. tools/list passes no arguments,
    // so a read_tool permit keeps the tool listed.
    policies.push(
      `permit(principal, action == Action::"call_tool", resource == Tool::${str(tool)}) when { ${inServer} && ${conds.join(" && ")} };`,
      `permit(principal, action == Action::"read_tool", resource == Tool::${str(tool)}) when { ${inServer} };`,
    );
  }
  if (plain.length)
    policies.unshift(
      `permit(principal, action == Action::"call_tool", resource) when { ${inServer} && ${tools(plain)}.contains(resource) };`,
    );
  const entities = [{ uid: { type: "MCP", id: server }, parents: [], attrs: {} }];
  return { policies, entities, warnings };
};

export const toolhiveTarget: Compiler = {
  id: "toolhive",
  kind: "gateway",
  mode: "per-profile",
  argSupport: "glob",
  compile(pack, profile, opts, spec) {
    const { policies, entities, warnings } = compileToolHive(
      pack,
      profile,
      serverNameOf(pack, opts),
    );
    const config = {
      version: "1.0",
      type: "cedarv1",
      cedar: { policies, entities_json: JSON.stringify(entities) },
    };
    return {
      filename: spec.files.out.replace("{profile}", profile),
      content: withHeader(pack, spec, stringify(config, { lineWidth: 0 }), profile),
      warnings,
    };
  },
  async evaluate(file, call) {
    const config = parseYaml(file.content) as {
      cedar: { policies: string[]; entities_json: string };
    };
    // ToolHive denies when no policy permits; an empty policy set cannot be parsed, so short-cut it.
    if (!config.cedar.policies?.length) return "deny";
    const toolUid = { type: "Tool", id: call.tool };
    const context = Object.fromEntries(
      Object.entries(call.args ?? {}).map(([k, v]) => [`arg_${k}`, v]),
    );
    const r = authorize(config.cedar.policies.join("\n"), {
      principal: { type: "Client", id: "client" },
      action: { type: "Action", id: "call_tool" },
      resource: toolUid,
      context,
      entities: [
        ...(JSON.parse(config.cedar.entities_json) as unknown[]),
        {
          uid: toolUid,
          attrs: { name: call.tool },
          parents: [{ type: "MCP", id: call.serverName }],
        },
      ],
    });
    return r.decision;
  },
};
