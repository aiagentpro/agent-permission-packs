// SPDX-License-Identifier: MIT
// SPDX-FileCopyrightText: 2026 The awesome-agent-permissions Authors

// One view of a pack, shared by its README and its site page, so the two never disagree.
import { COMPILERS } from "../../compilers/index.js";
import type { Compiler } from "../../compilers/types.js";
import { decide, enforceable } from "../../core/decide.js";
import {
  type ArgRule,
  type Decision,
  PROFILES,
  type ProfileName,
  RISK_CLASSES,
  type RiskClass,
  actionsOf,
  constraintArgs,
} from "../../core/model.js";
import { decisionTable } from "../../core/profiles.js";
import type { TargetSpec } from "../../core/targets.js";
import type { CatalogEntry } from "./catalog.js";
import { addCommand, outputsOf } from "./snippet.js";

export interface FileView {
  filename: string;
  content: string;
  lang: "json" | "toml" | "cedar" | "rego" | "";
}

export interface ProfileSnippet extends FileView {
  profile: ProfileName;
  command: string;
}

export interface TargetView {
  id: string;
  name: string;
  kind: "agent" | "gateway";
  docs: string;
  settings: { project?: string; user?: string };
  /** Agents: one snippet per profile. */
  profiles: ProfileSnippet[];
  /** Gateways: the single policy file holding every profile. */
  file?: FileView;
  /** Gateways: how to query the policy. */
  usage: string[];
  /** Known limits: documented differences from the reference decision, then the target's notes. */
  limits: string[];
}

export interface ToolView {
  name: string;
  class: RiskClass;
  source?: string;
  notes?: string;
  decisions: Record<ProfileName, Decision>;
  constrained: boolean;
}

export interface ConstraintView {
  tool: string;
  arg: string;
  rule: string;
  /** Targets that enforce at least part of the rule: always gateways, never agent settings. */
  enforcedBy: string[];
}

export interface ProfileSummary {
  profile: ProfileName;
  allow: RiskClass[];
  ask: RiskClass[];
  deny: RiskClass[];
}

export interface PackView {
  entry: CatalogEntry;
  targets: TargetView[];
  tools: ToolView[];
  constraints: ConstraintView[];
  profiles: ProfileSummary[];
  /** Every compiled file, in out/ order. */
  files: FileView[];
}

const langOf = (filename: string): FileView["lang"] => {
  const ext = filename.slice(filename.lastIndexOf(".") + 1);
  return ext === "json" || ext === "toml" || ext === "cedar" || ext === "rego" ? ext : "";
};

const ruleText = (r: ArgRule): string =>
  [
    r.in ? `in ${r.in.join(", ")}` : "",
    r.not_in ? `not in ${r.not_in.join(", ")}` : "",
    r.matches !== undefined ? `matches ${r.matches}` : "",
  ]
    .filter(Boolean)
    .join("; ");

/** How a gateway is called, read from the compiled file so the names are exact. */
const usageOf = (id: string, spec: TargetSpec, file: FileView): string[] => {
  if (id === "rego") {
    const pkg = /^package\s+(\S+)/m.exec(file.content)?.[1];
    const input = /^#\s*Input:\s*(.+)$/m.exec(file.content)?.[1];
    return [
      pkg ? `Query \`data.${pkg}.decision\`; it returns "allow", "ask" or "deny".` : "",
      input ? `Input: \`${input}\`` : "",
    ].filter(Boolean);
  }
  if (id === "cedar") {
    const resource = /resource == (McpServer::"[^"]+")/.exec(file.content)?.[1];
    const ann = spec.approval_annotation as { key: string; value: string } | undefined;
    return [
      resource
        ? `Authorize principal \`Agent\`, action \`Action::"call_tool"\`, resource \`${resource}\`, with context \`{tool, profile, args?}\`.`
        : "",
      ann
        ? `A permit annotated \`@${ann.key}("${ann.value}")\` means ask: hold the call until a person approves it.`
        : "",
    ].filter(Boolean);
  }
  return [];
};

export const buildPackView = (
  entry: CatalogEntry,
  specs: Record<string, TargetSpec>,
  compilers: Compiler[] = COMPILERS,
): PackView => {
  const pack = entry.pack;
  const outputs = outputsOf(pack, specs, compilers);
  const targets: TargetView[] = compilers.map((c) => {
    const spec = specs[c.id] as TargetSpec;
    const mine = outputs.filter((o) => o.compiler.id === c.id);
    const view: TargetView = {
      id: c.id,
      name: spec.name,
      kind: c.mode === "per-profile" ? "agent" : "gateway",
      docs: spec.docs,
      settings: { project: spec.files.project, user: spec.files.user },
      profiles: [],
      usage: [],
      limits: [
        ...(spec.limits ?? []).map((l) => l.note),
        ...((spec.notes as string[] | undefined) ?? []),
      ],
    };
    if (view.kind === "agent") {
      view.profiles = mine.map((o) => ({
        profile: o.profile as ProfileName,
        command: addCommand(pack, o.profile as string, c.id),
        filename: o.file.filename,
        content: o.file.content,
        lang: langOf(o.file.filename),
      }));
    } else if (mine[0]) {
      view.file = {
        filename: mine[0].file.filename,
        content: mine[0].file.content,
        lang: langOf(mine[0].file.filename),
      };
      view.usage = usageOf(c.id, spec, view.file);
    }
    return view;
  });

  const actions = actionsOf(pack);
  const tools: ToolView[] = Object.keys(actions)
    .sort()
    .map((name) => {
      const a = actions[name] as (typeof actions)[string];
      return {
        name,
        class: a.class,
        source: a.source,
        notes: a.notes,
        decisions: Object.fromEntries(
          PROFILES.map((p) => [p, decide(pack, p, name).decision]),
        ) as Record<ProfileName, Decision>,
        constrained: pack.constraints?.[name] !== undefined,
      };
    });

  const gateways = compilers.filter((c) => c.argSupport !== "none");
  const constraints: ConstraintView[] = Object.entries(pack.constraints ?? {})
    .sort(([a], [b]) => a.localeCompare(b))
    .flatMap(([tool, c]) =>
      constraintArgs(c).map(([arg, rule]) => ({
        tool,
        arg,
        rule: ruleText(rule),
        enforcedBy: gateways
          .filter((g) => enforceable(rule, g.argSupport))
          .map((g) => specs[g.id]?.name ?? g.id),
      })),
    );

  const profiles = PROFILES.map((profile) => {
    const t = decisionTable(pack, profile);
    const by = (d: Decision) => RISK_CLASSES.filter((c) => t[c] === d);
    return { profile, allow: by("allow"), ask: by("ask"), deny: by("deny") };
  });

  const files = outputs.map((o) => ({
    filename: o.file.filename,
    content: o.file.content,
    lang: langOf(o.file.filename),
  }));
  return { entry, targets, tools, constraints, profiles, files };
};

/** "allow read; ask write, egress; deny destructive, privilege" */
export const profileLine = (p: ProfileSummary): string =>
  (["allow", "ask", "deny"] as const)
    .filter((d) => p[d].length)
    .map((d) => `${d} ${p[d].join(", ")}`)
    .join("; ");
