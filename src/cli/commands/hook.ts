// SPDX-License-Identifier: MIT
// SPDX-FileCopyrightText: 2026 The agent-permission-packs Authors

// `hook`: decide one MCP tool call from an agent hook. The plugins run a bundled copy of the
// same code (plugins/agent-permission-packs/hook/aap-hook.mjs); this command lets anyone wire
// the hook into their own settings without the plugin.
import type { Pack } from "../../core/model.js";
import { listPacksIn, loadPackDir } from "../../core/packs.js";
import { HOOK_KINDS, type HookKind, hookOptions, runHook } from "../../hook/run.js";
import { buildTable } from "../../hook/table.js";
import type { Command } from "../command.js";
import { resolvePacksDir } from "../context.js";
import { EXIT, UsageError } from "../exit-codes.js";
import { packageVersion } from "../package.js";
import { loadScanConfig } from "../scan/sources.js";

const readStdin = async (): Promise<string> => {
  const chunks: Buffer[] = [];
  for await (const c of process.stdin) chunks.push(c as Buffer);
  return Buffer.concat(chunks).toString("utf8");
};

export const hookCommand: Command = {
  name: "hook",
  summary: "Decide one MCP tool call for an agent hook (the hook event is read from stdin)",
  usage: `hook <${HOOK_KINDS.join(" | ")}>`,
  optionHelp: [
    "  Profile: AAP_PROFILE=read-only|standard|full (default standard)",
    "  Draft packs are skipped unless AAP_INCLUDE_DRAFTS=1",
    "  Prints nothing when no pack applies, so the agent's own permission flow decides.",
  ],
  async run(ctx) {
    const kind = ctx.positionals[0];
    if (ctx.positionals.length !== 1 || !(HOOK_KINDS as readonly string[]).includes(kind ?? ""))
      throw new UsageError(`hook needs one of: ${HOOK_KINDS.join(", ")}`);
    const { io } = ctx;
    // From here on a failure must not block the agent: exit 0 with no decision.
    try {
      const packs = listPacksIn(resolvePacksDir(io, ctx.packsDir))
        .map((dir) => loadPackDir(dir).pack)
        .filter((p): p is Pack => !!p);
      const table = buildTable(packs, packageVersion(), loadScanConfig());
      const input = JSON.parse(await readStdin()) as unknown;
      const out = runHook(kind as HookKind, input, table, io, hookOptions(io.env));
      if (out) io.stdout(`${out}\n`);
    } catch (err) {
      io.stderr(`agent-permission-packs hook: ${(err as Error).message}\n`);
    }
    return EXIT.ok;
  },
};
