// SPDX-License-Identifier: MIT
// SPDX-FileCopyrightText: 2026 The agent-permission-packs Authors

import { existsSync } from "node:fs";
import { claudeServerName } from "../../compilers/claude-code/index.js";
import { compilePack } from "../../compilers/compile.js";
import { compilerFor } from "../../compilers/index.js";
import { PROFILES, type Pack, type ProfileName, actionsOf } from "../../core/model.js";
import { findPackDir, listPacksIn, loadPackDir } from "../../core/packs.js";
import { profileAdvice, profileSummary } from "../../core/profiles.js";
import { type TargetSpec, loadTargets } from "../../core/targets.js";
import { type Command, type CommandContext, emit } from "../command.js";
import { resolvePacksDir } from "../context.js";
import { EXIT, UsageError } from "../exit-codes.js";
import { type MergePlan, applyMerge, planDiff, planMerge } from "../merge/index.js";
import { displayPath, relocate, resolvePath } from "../paths.js";
import { matchPack } from "../scan/match.js";
import { loadScanConfig, readSources } from "../scan/sources.js";

/** Agent targets `add` can write. Gateways (Cedar, Rego) are files you deploy, not settings to merge. */
export const AGENT_TARGETS = ["claude-code", "codex", "cursor-cli", "cursor-ide"] as const;

const CAVEATS: Record<string, (scope: string) => string | undefined> = {
  "claude-code": (s) =>
    s === "project"
      ? "Claude Code applies project allow rules only after you accept workspace trust; deny and ask rules apply at once."
      : undefined,
  codex: (s) =>
    `Codex reads these tool settings from the [mcp_servers.<name>] table that defines the server, so keep them in the same file as its command${s === "project" ? "; a project .codex/config.toml applies only in trusted projects" : ""}.`,
  "cursor-ide": () =>
    "Cursor IDE cannot deny tools: anything outside the allowlist prompts, and Cursor documents the allowlist as not a security boundary.",
};

/** The name this pack's server has in the user's agent configs, when exactly one is configured. */
const detectAlias = (ctx: CommandContext, pack: Pack): string | undefined => {
  try {
    const found = readSources(ctx.io, loadScanConfig()).servers.filter((s) =>
      matchPack(s.def, [pack]),
    );
    const names = [...new Set(found.map((s) => s.name))];
    return names.length === 1 ? names[0] : undefined;
  } catch {
    return undefined;
  }
};

const settingsFile = (spec: TargetSpec, scope: "project" | "user"): string => {
  const f = spec.files[scope];
  if (!f) throw new UsageError(`${spec.name} has no ${scope} settings file`);
  return f;
};

export const addCommand: Command = {
  name: "add",
  summary: "Apply a pack's profile to an agent settings file, showing a diff first",
  usage:
    "add <pack> --profile <read-only|standard|full> --target <t|all> [--as <name>] [--scope project|user]",
  options: {
    profile: { type: "string" },
    target: { type: "string" },
    as: { type: "string" },
    scope: { type: "string" },
    yes: { type: "boolean", short: "y" },
    "dry-run": { type: "boolean" },
    print: { type: "boolean" },
    "allow-draft": { type: "boolean" },
    replace: { type: "boolean" },
  },
  optionHelp: [
    "  --profile <p>     read-only, standard or full",
    "  --target <t>      claude-code, codex, cursor-cli, cursor-ide, or all (every agent with a settings file here)",
    "  --as <name>       the name your agent config gives the server (detected when only one matches)",
    "  --scope <s>       project (default) or user",
    "  -y, --yes         write without asking",
    "      --dry-run     show the diff only",
    "      --print       print the snippet to paste by hand, change nothing",
    "      --allow-draft allow a pack that is not human-verified yet",
    "      --replace     replace your own rules for this server's tools instead of keeping them",
  ],
  async run(ctx) {
    const { io, values } = ctx;
    if (ctx.positionals.length !== 1)
      throw new UsageError(
        "add needs one pack, for example: add github --profile read-only --target claude-code",
      );
    const profile = values.profile as ProfileName | undefined;
    if (!profile || !PROFILES.includes(profile))
      throw new UsageError(`--profile must be one of ${PROFILES.join(", ")}`);
    const scope = ((values.scope as string | undefined) ?? "project") as "project" | "user";
    if (scope !== "project" && scope !== "user")
      throw new UsageError("--scope must be project or user");
    const targetArg = values.target as string | undefined;
    if (!targetArg)
      throw new UsageError(`--target is required: ${AGENT_TARGETS.join(", ")} or all`);

    const packsDir = resolvePacksDir(io, ctx.packsDir);
    const dir = findPackDir(packsDir, ctx.positionals[0] as string);
    if (!dir) {
      const known = listPacksIn(packsDir)
        .map((d) => d.split(/[\\/]/).pop())
        .slice(0, 10);
      throw new UsageError(
        `no pack named '${ctx.positionals[0]}'; some packs: ${known.join(", ")}`,
      );
    }
    const loaded = loadPackDir(dir);
    const pack = loaded.pack;
    if (!pack)
      throw new UsageError(`pack '${ctx.positionals[0]}' is invalid; run validate for details`);
    if (pack.status === "draft" && !values["allow-draft"]) {
      io.stderr(
        `error: '${pack.id}' is a DRAFT pack: its classes come from automation and no person has verified them.\nReview it first, then pass --allow-draft to use it anyway.\n`,
      );
      return EXIT.validation;
    }

    const targets = loadTargets();
    const ids = targetArg === "all" ? [...AGENT_TARGETS] : [targetArg];
    for (const id of ids) {
      if (!(AGENT_TARGETS as readonly string[]).includes(id)) {
        throw new UsageError(
          `--target ${id} is not an agent settings target; Cedar and Rego files are in the pack's out/ folder`,
        );
      }
    }
    const alias = (values.as as string | undefined) ?? detectAlias(ctx, pack) ?? pack.id;
    const tools = Object.keys(actionsOf(pack));
    const plans: { plan: MergePlan; warnings: string[]; caveat?: string; snippet: string }[] = [];
    for (const id of ids) {
      const spec = targets[id] as TargetSpec;
      const file = resolvePath(
        relocate(settingsFile(spec, scope), loadScanConfig().config_dirs ?? [], io),
        io.cwd,
        io,
      );
      if (targetArg === "all" && !existsSync(file)) continue;
      const compiler = compilerFor(id);
      const all = compilePack(pack, [compiler], targets, { serverName: alias });
      const chosen = all.find((r) => r.profile === profile);
      if (!chosen) throw new Error(`no ${id} output for ${profile}`);
      const serverName = id === "claude-code" ? claudeServerName(alias) : alias;
      const plan = planMerge({
        target: id,
        file,
        label: displayPath(file, io.cwd, io),
        serverName,
        tools,
        snippet: chosen.file.content,
        known: all.map((r) => r.file.content),
        onConflict: values.replace ? "replace" : "keep",
      });
      plans.push({
        plan,
        warnings: chosen.file.warnings,
        caveat: CAVEATS[id]?.(scope),
        snippet: chosen.file.content,
      });
    }
    if (!plans.length)
      throw new UsageError(
        `no agent settings files found for --target all (${scope} scope); name a target instead`,
      );

    if (values.print) {
      emit(
        ctx,
        {
          snippets: plans.map((p) => ({
            target: p.plan.target,
            file: p.plan.label,
            snippet: p.snippet,
          })),
        },
        plans.map((p) => `# ${p.plan.target}: paste into ${p.plan.label}\n${p.snippet}`).join("\n"),
      );
      return EXIT.ok;
    }

    const counts = profileSummary(pack, profile);
    const advice = profileAdvice(pack, profile);
    const header = [
      `${pack.id} (${pack.status}) -> profile ${profile}, server name '${alias}'`,
      `${profile} allows ${counts.allow}, asks about ${counts.ask} and denies ${counts.deny} of ${counts.total} tools.`,
      ...(advice ? [`hint: ${advice}`] : []),
      ...(pack.status === "draft" ? ["DRAFT: not human-verified. Review the diff carefully."] : []),
      ...(pack.status === "checked"
        ? [
            "AI-checked: classes checked against the server's source, not yet confirmed by a person.",
          ]
        : []),
    ];
    const body: string[] = [...header];
    for (const p of plans) {
      body.push("", p.plan.changed ? planDiff(p.plan) : `${p.plan.label}: already up to date`);
      for (const c of p.plan.conflicts) body.push(`conflict: ${c.message}`);
    }
    const summary = plans.map((p) => ({
      target: p.plan.target,
      file: p.plan.label,
      changed: p.plan.changed,
      added: p.plan.added.length,
      removed: p.plan.removed.length,
      conflicts: p.plan.conflicts,
    }));
    if (!ctx.json) io.stdout(`${body.join("\n")}\n`);

    const anyChange = plans.some((p) => p.plan.changed);
    if (values["dry-run"] || !anyChange) {
      if (ctx.json) emit(ctx, { ok: true, written: false, plans: summary, tools: counts }, "");
      return EXIT.ok;
    }
    if (!values.yes) {
      if (!io.confirm) {
        io.stderr(
          "error: not a terminal; pass --yes to write, or --dry-run to only show the diff\n",
        );
        return EXIT.declined;
      }
      if (!(await io.confirm("Write these changes?"))) {
        io.stderr("Nothing was written.\n");
        return EXIT.declined;
      }
    }
    const written = plans
      .filter((p) => p.plan.changed)
      .map((p) => ({ target: p.plan.target, file: p.plan.label, ...applyMerge(p.plan) }));
    const notes = [...new Set(plans.flatMap((p) => [...(p.caveat ? [p.caveat] : [])]))];
    emit(
      ctx,
      {
        ok: true,
        written: true,
        plans: summary,
        tools: counts,
        files: written.map((w) => w.file),
        notes,
      },
      [
        `Wrote ${written.map((w) => w.file).join(", ")} (previous version kept as .bak).`,
        ...notes.map((n) => `note: ${n}`),
      ].join("\n"),
    );
    return EXIT.ok;
  },
};
