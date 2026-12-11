// SPDX-License-Identifier: MIT
// SPDX-FileCopyrightText: 2026 The agent-permission-packs Authors

import { type ArgRule, type Pack, type ProfileName, constraintArgs } from "../../core/model.js";
import { decisionTable } from "../../core/profiles.js";
import type { TargetSpec } from "../../core/targets.js";
import { authorize } from "../cedar/engine.js";
import { serverNameOf, sortedTools, toolsByDecision, withHeader } from "../common.js";
import type { Compiler } from "../types.js";

/**
 * Docker AI Governance MCP policies (Cedar, `MCP` namespace). See src/compilers/docker/README.md.
 *   action    MCP::Action::"<targets.yaml docker.action>"
 *   resource  MCP::Tool, child of MCP::Server::"<server>", matched on resource.name
 *   context   { args: <the tool call's arguments> }
 * Docker has no profile in its request, so each profile is its own policy, applied to an org or team.
 */
const str = (s: string): string => JSON.stringify(s);
const like = (pattern: string): string =>
  `"${pattern.replace(/\\/g, "\\\\").replace(/"/g, '\\"')}"`;

interface DockerSpec {
  action: string;
  approval: { key: string; value: string };
}

const dockerSpec = (spec: TargetSpec): DockerSpec => {
  const action = spec.action as string | undefined;
  const approval = spec.approval_annotation as DockerSpec["approval"] | undefined;
  if (!action) throw new Error("targets.yaml: docker.action must be set");
  if (!approval?.key) throw new Error("targets.yaml: docker.approval_annotation.key must be set");
  return { action, approval };
};

const argExpr = (arg: string) => `context.args[${str(arg)}]`;

/** True when the argument breaks the rule; a missing argument breaks it too, as in the reference. */
const violation = (arg: string, rule: ArgRule): string | undefined => {
  const parts: string[] = [];
  if (rule.not_in)
    parts.push(rule.not_in.map((p) => `${argExpr(arg)} like ${like(p)}`).join(" || "));
  if (rule.in)
    parts.push(`!(${rule.in.map((p) => `${argExpr(arg)} like ${like(p)}`).join(" || ")})`);
  if (!parts.length) return undefined;
  return `!(context.args has ${str(arg)}) || ${parts.map((p) => `(${p})`).join(" || ")}`;
};

export const compileDocker = (
  pack: Pack,
  profile: ProfileName,
  server: string,
  spec: TargetSpec,
): { body: string; warnings: string[] } => {
  const { action, approval } = dockerSpec(spec);
  const warnings: string[] = [];
  const head = `principal, action == MCP::Action::${str(action)}, resource`;
  const inServer = `resource in MCP::Server::${str(server)}`;
  const set = (xs: string[]) => `[${xs.map(str).join(", ")}]`;
  const ann = `@${approval.key}(${str(approval.value)})\n`;
  const by = toolsByDecision(pack, profile);
  const blocks: string[] = [];

  if (by.allow.length)
    blocks.push(
      `permit (${head})\nwhen { ${inServer} && ${set(by.allow)}.contains(resource.name) };`,
    );
  if (by.ask.length)
    blocks.push(
      `${ann}permit (${head})\nwhen { ${inServer} && ${set(by.ask)}.contains(resource.name) };`,
    );
  // Tools missing from the pack are treated as destructive. Deny needs no policy: Docker denies by default.
  const unknown = decisionTable(pack, profile).destructive;
  if (unknown !== "deny") {
    blocks.push(
      `// Tools not in this pack are treated as destructive.\n${unknown === "ask" ? ann : ""}permit (${head})\nwhen { ${inServer} && !(${set(sortedTools(pack))}.contains(resource.name)) };`,
    );
  }

  const constrained = Object.entries(pack.constraints ?? {}).sort(([a], [b]) => a.localeCompare(b));
  if (constrained.length) blocks.push("// Argument constraints. A forbid beats every permit.");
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
        `forbid (${head})\nwhen { ${inServer} && resource.name == ${str(tool)} && context has args && (${v}) };`,
      );
    }
  }
  if (!blocks.length)
    blocks.push("// This profile allows no tools of this server; Docker denies by default.");
  return { body: blocks.join("\n\n"), warnings };
};

export const dockerTarget: Compiler = {
  id: "docker",
  kind: "gateway",
  mode: "per-profile",
  argSupport: "glob",
  compile(pack, profile, opts, spec) {
    const { body, warnings } = compileDocker(pack, profile, serverNameOf(pack, opts), spec);
    return {
      filename: spec.files.out.replace("{profile}", profile),
      content: withHeader(pack, spec, body, profile),
      warnings,
    };
  },
  async evaluate(file, call) {
    const toolUid = { type: "MCP::Tool", id: `${call.serverName}/${call.tool}` };
    const r = authorize(file.content, {
      principal: { type: "MCP::User", id: "user" },
      action: { type: "MCP::Action", id: /MCP::Action::"([^"]+)"/.exec(file.content)?.[1] ?? "" },
      resource: toolUid,
      context: call.args ? { args: call.args } : {},
      entities: [
        {
          uid: toolUid,
          attrs: { name: call.tool },
          parents: [{ type: "MCP::Server", id: call.serverName }],
        },
        { uid: { type: "MCP::Server", id: call.serverName }, attrs: {}, parents: [] },
      ],
    });
    if (r.decision === "deny") return "deny";
    // The only annotation this compiler writes is the approval one.
    return r.policies.some((p) => /^\s*@\w+\(/m.test(p)) ? "ask" : "allow";
  },
};
