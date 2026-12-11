// SPDX-License-Identifier: MIT
// SPDX-FileCopyrightText: 2026 The agent-permission-packs Authors

// Draft every server in tools/seed/servers.yaml. Resumable; never overwrites an existing pack.
// Usage: tsx tools/scripts/bulk-draft.ts [--limit N] [--dry-run] [--retry reason,reason]
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { parseArgs } from "node:util";
import { parse as parseYaml } from "yaml";
import { loadDraftConfig } from "../../src/core/draft/build.js";
import { draftServer, failureReason } from "../../src/core/draft/run.js";
import { sweepSandboxes } from "../../src/core/draft/sandbox.js";
import type { Pack } from "../../src/core/model.js";
import { listPackDirs, loadPackDir } from "../../src/core/packs.js";
import {
  type DraftState,
  type SeedServer,
  assignIds,
  existingPackFor,
  forgetFailures,
  pickDistribution,
  redactPaths,
  writeDraftIfNew,
} from "./seed/bulk.js";
import { pool } from "./seed/http.js";

interface BulkConfig {
  bulk_draft: {
    concurrency: number;
    success_target: number;
    state_file: string;
    report_file: string;
  };
}
const cfg = (parseYaml(readFileSync("config/seed.yaml", "utf8")) as BulkConfig).bulk_draft;
const { values } = parseArgs({
  options: {
    limit: { type: "string" },
    "dry-run": { type: "boolean", default: false },
    retry: { type: "string" },
  },
});
const servers = (
  parseYaml(readFileSync("tools/seed/servers.yaml", "utf8")) as { servers: SeedServer[] }
).servers.slice(0, values.limit ? Number(values.limit) : undefined);
const existing = new Set(listPackDirs(".").map((d) => d.split("/").pop() as string));
const ids = assignIds(servers, existing);
const state: DraftState = existsSync(cfg.state_file)
  ? JSON.parse(readFileSync(cfg.state_file, "utf8"))
  : { done: {} };
if (values.retry) {
  const again = forgetFailures(state, values.retry.split(","));
  console.error(`[bulk] retrying ${again.length} earlier failure(s): ${values.retry}`);
}
const save = () => {
  for (const v of Object.values(state.done)) if (v.message) v.message = redactPaths(v.message);
  writeFileSync(cfg.state_file, `${JSON.stringify(state, null, 2)}\n`);
};
const draftConfig = loadDraftConfig();

const packs = listPackDirs(".")
  .map((d) => loadPackDir(d).pack)
  .filter((p): p is Pack => !!p);
// Servers that an existing pack already covers are recorded under that pack and not drafted again.
for (const s of servers) {
  const covered = existingPackFor(s, packs);
  if (covered && !state.done[s.name]) state.done[s.name] = { id: covered, ok: true };
}
const todo = servers.filter((s) => !state.done[s.name]);
console.error(`[bulk] ${servers.length} servers, ${todo.length} to draft`);
if (!values["dry-run"]) {
  const swept = sweepSandboxes();
  if (swept) console.error(`[bulk] removed ${swept} leftover sandbox container(s)`);
}
await pool(todo, cfg.concurrency, async (s) => {
  const id = ids.get(s.name) as string;
  const pick = pickDistribution(s);
  if (!pick) {
    state.done[s.name] = {
      id,
      ok: false,
      reason: "unsupported",
      message: "no distribution the sandbox can run",
    };
    return save();
  }
  if (values["dry-run"]) {
    console.log(`${s.rank}\t${id}\t${pick.distribution.type}\t${pick.version ?? ""}`);
    return;
  }
  try {
    const d = await draftServer(
      { distribution: pick.distribution, version: pick.version, id, name: s.title },
      draftConfig,
    );
    writeDraftIfNew(join("packs", "mcp", id), d);
    state.done[s.name] = { id, ok: true };
  } catch (e) {
    // Keep the end of the message: install errors start with the command line and end with the cause.
    const m = (e as Error).message;
    const message = m.length > 400 ? `${m.slice(0, 120)} … ${m.slice(-280)}` : m;
    state.done[s.name] = { id, ok: false, reason: failureReason(message), message };
  }
  save();
  console.error(
    `[bulk] ${Object.keys(state.done).length}/${servers.length} ${id} ${state.done[s.name]?.ok ? "ok" : state.done[s.name]?.reason}`,
  );
});

if (!values["dry-run"]) {
  const swept = sweepSandboxes();
  if (swept)
    console.error(`[bulk] removed ${swept} sandbox container(s) that outlived their draft`);
  // Only servers in the current seed list: entries for servers that left the list stay in the state
  // (so a returning server is not drafted twice) but are not reported.
  const current = new Set(servers.map((x) => x.name));
  const entries = Object.entries(state.done).filter(([name]) => current.has(name));
  const ok = entries.filter(([, v]) => v.ok).length;
  const failures = entries
    .filter(([, v]) => !v.ok)
    .map(([name, v]) => ({ name, id: v.id, reason: v.reason, message: v.message }))
    .sort((a, b) => a.name.localeCompare(b.name));
  const byReason = failures.reduce<Record<string, number>>((acc, f) => {
    acc[f.reason ?? "error"] = (acc[f.reason ?? "error"] ?? 0) + 1;
    return acc;
  }, {});
  writeFileSync(
    cfg.report_file,
    `${JSON.stringify({ total: entries.length, drafted: ok, target: cfg.success_target, failures_by_reason: byReason, failures }, null, 2)}\n`,
  );
  console.error(
    `[bulk] drafted ${ok} of ${entries.length} (target ${cfg.success_target}); report in ${cfg.report_file}`,
  );
}
