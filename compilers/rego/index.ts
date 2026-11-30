// SPDX-License-Identifier: MIT
// SPDX-FileCopyrightText: 2026 The agent-permission-packs Authors

import {
  type Decision,
  PROFILES,
  type Pack,
  RISK_CLASSES,
  actionsOf,
  constraintArgs,
} from "../../core/model.js";
import { decisionTable } from "../../core/profiles.js";
import { serverNameOf, sortedTools, withHeader } from "../common.js";
import type { Compiler } from "../types.js";
import { opaEval } from "./engine.js";

/** Rego package segment for a server name. Rego names cannot start with a digit, so those get "s_". */
export const regoPackage = (server: string): string =>
  `agent_permissions.${server.replace(/[^A-Za-z0-9_]/g, "_").replace(/^(?=[0-9])/, "s_")}`;

const q = (s: string): string => JSON.stringify(s);

/** A glob with * wildcards as an anchored regular expression. */
const globRegex = (p: string): string =>
  `^${p
    .split("*")
    .map((s) => s.replace(/[.+?^${}()|[\]\\]/g, "\\$&"))
    .join(".*")}$`;

export const compileRego = (pack: Pack, server: string): string => {
  const actions = actionsOf(pack);
  const tools = sortedTools(pack);
  const lines: string[] = [
    `package ${regoPackage(server)}`,
    "",
    '# Input: {"profile": "read-only" | "standard" | "full", "tool": string, "args"?: object}',
    '# Query data.<package>.decision for "allow", "ask" or "deny".',
    "",
    'default decision := "deny"',
    "",
    "default violated := false",
    "",
    "classes := {",
    ...tools.map((t) => `\t${q(t)}: ${q(actions[t]?.class ?? "destructive")},`),
    "}",
    "",
    "profiles := {",
  ];
  for (const p of PROFILES) {
    const table = decisionTable(pack, p);
    lines.push(
      `\t${q(p)}: {`,
      ...RISK_CLASSES.map((c) => `\t\t${q(c)}: ${q(table[c] as Decision)},`),
      "\t},",
    );
  }
  lines.push(
    "}",
    "",
    "# Tools missing from the pack are treated as destructive.",
    "class := classes[input.tool]",
    "",
    'class := "destructive" if not classes[input.tool]',
    "",
    'decision := "deny" if violated',
    "",
    "decision := profiles[input.profile][class] if not violated",
  );

  for (const [tool, c] of Object.entries(pack.constraints ?? {}).sort(([a], [b]) =>
    a.localeCompare(b),
  )) {
    for (const [arg, rule] of constraintArgs(c)) {
      const v = /^[A-Za-z_][A-Za-z0-9_]*$/.test(arg)
        ? `input.args.${arg}`
        : `input.args[${q(arg)}]`;
      const guard = [`\tinput.tool == ${q(tool)}`, "\tis_object(input.args)"];
      lines.push("", `# Constraint: ${tool}.${arg}`, "violated if {", ...guard, `\tnot ${v}`, "}");
      for (const p of rule.not_in ?? []) {
        lines.push("", "violated if {", ...guard, `\tregex.match(${q(globRegex(p))}, ${v})`, "}");
      }
      if (rule.in) {
        lines.push("", "violated if {", ...guard, `\tnot ${allowedName(tool, arg)}`, "}");
        lines.push(
          "",
          ...rule.in.flatMap((p) => [
            `${allowedName(tool, arg)} if regex.match(${q(globRegex(p))}, ${v})`,
            "",
          ]),
        );
        lines.pop();
      }
      if (rule.matches !== undefined) {
        lines.push(
          "",
          "violated if {",
          ...guard,
          `\tnot regex.match(${q(rule.matches)}, ${v})`,
          "}",
        );
      }
    }
  }
  return lines.join("\n");
};

const allowedName = (tool: string, arg: string): string =>
  `allowed_${`${tool}_${arg}`.replace(/[^A-Za-z0-9_]/g, "_")}`;

export const regoTarget: Compiler = {
  id: "rego",
  kind: "gateway",
  mode: "all-profiles",
  argSupport: "regex",
  compile(pack, _profile, opts, spec) {
    const server = serverNameOf(pack, opts);
    return {
      filename: spec.files.out.replace("{id}", pack.id),
      content: withHeader(pack, spec, compileRego(pack, server)),
      warnings: [],
    };
  },
  async evaluate(file, call) {
    const input: Record<string, unknown> = { profile: call.profile, tool: call.tool };
    if (call.args) input.args = call.args;
    const v = opaEval(file.content, `data.${regoPackage(call.serverName)}.decision`, input);
    if (v === "allow" || v === "ask" || v === "deny") return v;
    throw new Error(`Rego returned ${JSON.stringify(v)} for ${call.tool}`);
  },
};
