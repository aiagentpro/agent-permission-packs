// SPDX-License-Identifier: MIT
// SPDX-FileCopyrightText: 2026 The agent-permission-packs Authors

import { decide } from "../../core/decide.js";
import { type ArgRule, PROFILES, type Pack, constraintArgs } from "../../core/model.js";
import { decisionTable } from "../../core/profiles.js";
import type { TargetSpec } from "../../core/targets.js";
import { serverNameOf, sortedTools, withHeader } from "../common.js";
import type { Compiler } from "../types.js";
import { authorize } from "./engine.js";

/**
 * Entity model (see src/compilers/cedar/README.md):
 *   principal  Agent::"<any>"
 *   action     Action::"call_tool"
 *   resource   McpServer::"<server name>"
 *   context    { tool: String, profile: String, args?: Record<String, String> }
 * Allow is a plain permit; ask is a permit carrying the approval annotation; deny is no permit (or a forbid).
 */
const str = (s: string): string => JSON.stringify(s);
const like = (pattern: string): string =>
  `"${pattern.replace(/\\/g, "\\\\").replace(/"/g, '\\"')}"`;

const approvalOf = (spec: TargetSpec): { key: string; value: string } => {
  const a = spec.approval_annotation as { key: string; value: string } | undefined;
  if (!a?.key) throw new Error("targets.yaml: cedar.approval_annotation.key must be set");
  return a;
};

const argExpr = (arg: string) => `context.args[${str(arg)}]`;

/** Cedar condition that is true when the argument breaks the rule. Regex rules cannot be expressed. */
const violation = (arg: string, rule: ArgRule): string | undefined => {
  const parts: string[] = [];
  if (rule.not_in)
    parts.push(rule.not_in.map((p) => `${argExpr(arg)} like ${like(p)}`).join(" || "));
  if (rule.in)
    parts.push(`!(${rule.in.map((p) => `${argExpr(arg)} like ${like(p)}`).join(" || ")})`);
  if (!parts.length) return undefined;
  return `!(context.args has ${str(arg)}) || ${parts.map((p) => `(${p})`).join(" || ")}`;
};

export const compileCedar = (
  pack: Pack,
  server: string,
  spec: TargetSpec,
): { body: string; warnings: string[] } => {
  const approval = approvalOf(spec);
  const warnings: string[] = [];
  const res = `resource == McpServer::${str(server)}`;
  const head = `principal, action == Action::"call_tool", ${res}`;
  const blocks: string[] = [];
  const tools = sortedTools(pack);

  for (const profile of PROFILES) {
    const allow: string[] = [];
    const ask: string[] = [];
    for (const t of tools) {
      const d = decide(pack, profile, t).decision;
      if (d === "allow") allow.push(t);
      if (d === "ask") ask.push(t);
    }
    const set = (xs: string[]) => `[${xs.map(str).join(", ")}]`;
    blocks.push(`// Profile: ${profile}`);
    if (allow.length) {
      blocks.push(
        `permit (${head})\nwhen { context.profile == ${str(profile)} && ${set(allow)}.contains(context.tool) };`,
      );
    }
    if (ask.length) {
      blocks.push(
        `@${approval.key}(${str(approval.value)})\npermit (${head})\nwhen { context.profile == ${str(profile)} && ${set(ask)}.contains(context.tool) };`,
      );
    }
    // Tools missing from the pack are treated as destructive.
    const unknown = decisionTable(pack, profile).destructive;
    if (unknown !== "deny") {
      const ann = unknown === "ask" ? `@${approval.key}(${str(approval.value)})\n` : "";
      blocks.push(
        `// Tools not in this pack are treated as destructive.\n${ann}permit (${head})\nwhen { context.profile == ${str(profile)} }\nunless { ${set(tools)}.contains(context.tool) };`,
      );
    }
  }

  const constrained = Object.entries(pack.constraints ?? {}).sort(([a], [b]) => a.localeCompare(b));
  if (constrained.length)
    blocks.push(
      "// Argument constraints. They apply when the gateway passes arguments in context.args.",
    );
  for (const [tool, c] of constrained) {
    for (const [arg, rule] of constraintArgs(c)) {
      if (rule.matches !== undefined) {
        warnings.push(
          `constraint ${tool}.${arg} uses a regular expression, which Cedar cannot express; it is skipped`,
        );
        blocks.push(
          `// Skipped: ${tool}.${arg} matches /${rule.matches}/ (Cedar has no regular expressions).`,
        );
      }
      const v = violation(arg, rule);
      if (!v) continue;
      blocks.push(
        `forbid (${head})\nwhen { context.tool == ${str(tool)} && context has args && (${v}) };`,
      );
    }
  }
  return { body: blocks.join("\n\n"), warnings };
};

export const cedarTarget: Compiler = {
  id: "cedar",
  kind: "gateway",
  mode: "all-profiles",
  argSupport: "glob",
  compile(pack, _profile, opts, spec) {
    const server = serverNameOf(pack, opts);
    const { body, warnings } = compileCedar(pack, server, spec);
    return {
      filename: spec.files.out.replace("{id}", pack.id),
      content: withHeader(pack, spec, body),
      warnings,
    };
  },
  async evaluate(file, call) {
    const context: Record<string, unknown> = { tool: call.tool, profile: call.profile };
    if (call.args) context.args = call.args;
    const r = authorize(file.content, {
      principal: { type: "Agent", id: "agent" },
      action: { type: "Action", id: "call_tool" },
      resource: { type: "McpServer", id: call.serverName },
      context,
    });
    if (r.decision === "deny") return "deny";
    return r.policies.some((p) => /^\s*@approval\(/m.test(p) || p.includes("@requireApproval"))
      ? "ask"
      : "allow";
  },
};
