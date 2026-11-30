// SPDX-License-Identifier: MIT
// SPDX-FileCopyrightText: 2026 The awesome-agent-permissions Authors

// scan: list configured MCP servers, the pack for each and the profile each target applies.
// Output is built only from server names, file locations and pack data, never from a server's
// command line, env, headers or URL, which often hold secrets.
import { actionsOf } from "../../core/model.js";
import type { Pack } from "../../core/model.js";
import { listPacksIn, loadPackDir } from "../../core/packs.js";
import { type Command, type CommandContext, emit } from "../command.js";
import { resolvePacksDir } from "../context.js";
import { EXIT, type ExitCode } from "../exit-codes.js";
import { dialectFor } from "../merge/dialects.js";
import { detectProfile } from "../merge/state.js";
import { matchPack } from "../scan/match.js";
import { type ProfileRulesProvider, compilerProvider } from "../scan/profiles.js";
import { type FoundServer, type ScanConfig, loadScanConfig, readSources } from "../scan/sources.js";

export interface TargetReport {
  target: string;
  state: "no-rules" | "profile" | "custom" | "unknown";
  profile?: string;
}

export interface ServerReport {
  name: string;
  source: string;
  agent: string;
  scope: string;
  transport: string;
  pack: { id: string; status: string } | null;
  targets: TargetReport[];
  covered: boolean;
  add: string | null;
}

export interface ScanReport {
  ok: boolean;
  servers: ServerReport[];
  warnings: string[];
  requestPackUrl: string;
}

const shellArg = (s: string): string =>
  /^[A-Za-z0-9._@:/-]+$/.test(s) ? s : `'${s.replace(/'/g, "'\\''")}'`;

const loadPacks = (packsDir: string): Pack[] =>
  listPacksIn(packsDir)
    .map((dir) => loadPackDir(dir).pack)
    .filter((p): p is Pack => !!p && p.kind === "mcp");

const stateLabel = (t: TargetReport): string =>
  t.state === "profile"
    ? `matches profile ${t.profile}`
    : t.state === "no-rules"
      ? "no rules"
      : t.state === "custom"
        ? "custom rules"
        : "has rules (profile check needs this target's compiler)";

export const scan = (
  ctx: CommandContext,
  provider: ProfileRulesProvider = compilerProvider(),
  config: ScanConfig = loadScanConfig(),
): ScanReport => {
  const packs = loadPacks(resolvePacksDir(ctx.io, ctx.packsDir));
  const input = readSources(ctx.io, config);
  const scopesOf = (target: string) =>
    new Set(config.sources.filter((s) => s.rules === target).map((s) => s.scope));

  const report = (s: FoundServer): ServerReport => {
    const base = {
      name: s.name,
      source: s.source,
      agent: s.agent,
      scope: s.scope,
      transport: s.def.transport,
    };
    const hit = matchPack(s.def, packs);
    if (!hit) return { ...base, pack: null, targets: [], covered: false, add: null };
    const tools = Object.keys(actionsOf(hit.pack));
    const targets: TargetReport[] = (config.agents[s.agent] ?? []).map((target) => {
      const files = input.rules.filter((r) => r.target === target);
      const state = detectProfile(
        dialectFor(target),
        files,
        s.name,
        tools,
        provider(hit.pack, target, s.name),
      );
      return { target, ...state };
    });
    const covered = targets.some((t) => t.state === "profile");
    const todo = targets.find((t) => t.state !== "profile");
    let add: string | null = null;
    if (todo) {
      const scopes = scopesOf(todo.target);
      const scope = scopes.has(s.scope) ? s.scope : ([...scopes][0] ?? s.scope);
      add = [
        config.command,
        "add",
        hit.pack.id,
        "--profile",
        config.suggested_profile,
        "--target",
        todo.target,
        "--scope",
        scope,
        "--as",
        shellArg(s.name),
        ...(hit.pack.status === "draft" ? ["--allow-draft"] : []),
      ].join(" ");
    }
    return {
      ...base,
      pack: { id: hit.pack.id, status: hit.pack.status },
      targets,
      covered,
      add,
    };
  };

  const servers = input.servers.map(report);
  return {
    ok: servers.every((s) => s.covered),
    servers,
    warnings: input.warnings,
    requestPackUrl: config.request_pack_url,
  };
};

export const formatScan = (r: ScanReport): string => {
  const lines: string[] = [];
  for (const w of r.warnings) lines.push(`warning: ${w}`);
  if (!r.servers.length) {
    lines.push("No MCP servers found in the agent config files scan reads.");
    return lines.join("\n");
  }
  lines.push(`Found ${r.servers.length} MCP server(s).`, "");
  for (const s of r.servers) {
    lines.push(`${s.name}  (${s.source}, ${s.agent} ${s.scope}, ${s.transport})`);
    if (!s.pack) {
      lines.push(`  pack: none yet. Request one: ${r.requestPackUrl}`, "");
      continue;
    }
    lines.push(`  pack: ${s.pack.id} (${s.pack.status})`);
    for (const t of s.targets) lines.push(`  ${t.target}: ${stateLabel(t)}`);
    if (s.add) lines.push(`  fix: ${s.add}`);
    lines.push("");
  }
  const covered = r.servers.filter((s) => s.covered).length;
  lines.push(`${covered} of ${r.servers.length} server(s) have a profile applied.`);
  return lines.join("\n");
};

export const runScan = async (
  ctx: CommandContext,
  provider?: ProfileRulesProvider,
): Promise<ExitCode> => {
  const r = scan(ctx, provider);
  emit(ctx, r, formatScan(r));
  return ctx.values.strict && !r.ok ? EXIT.validation : EXIT.ok;
};

export const scanCommand: Command = {
  name: "scan",
  summary: "List configured MCP servers, their pack and the profile applied",
  usage: "scan [--strict]",
  options: { strict: { type: "boolean" } },
  optionHelp: ["  --strict   exit 2 when any server has no pack profile applied (for a team's CI)"],
  run: (ctx) => runScan(ctx),
};
