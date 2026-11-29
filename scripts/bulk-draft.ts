// SPDX-License-Identifier: MIT
// SPDX-FileCopyrightText: 2026 The awesome-agent-permissions Authors
// Draft every server in seed/servers.yaml. Resumable; never overwrites an existing pack.
// Usage: tsx scripts/bulk-draft.ts [--limit N] [--dry-run]
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { parseArgs } from "node:util";
import { parse as parseYaml } from "yaml";
import { loadDraftConfig } from "../core/draft/build.js";
import { draftServer, failureReason } from "../core/draft/run.js";
import { listPackDirs } from "../core/packs.js";
import { type DraftState, type SeedServer, assignIds, pickDistribution } from "./seed/bulk.js";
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
  options: { limit: { type: "string" }, "dry-run": { type: "boolean", default: false } },
});
const servers = (
  parseYaml(readFileSync("seed/servers.yaml", "utf8")) as { servers: SeedServer[] }
).servers.slice(0, values.limit ? Number(values.limit) : undefined);
const existing = new Set(listPackDirs(".").map((d) => d.split("/").pop() as string));
const ids = assignIds(servers, existing);
const state: DraftState = existsSync(cfg.state_file)
  ? JSON.parse(readFileSync(cfg.state_file, "utf8"))
  : { done: {} };
const save = () => writeFileSync(cfg.state_file, `${JSON.stringify(state, null, 2)}\n`);
const draftConfig = loadDraftConfig();

const todo = servers.filter((s) => !state.done[s.name]);
console.error(`[bulk] ${servers.length} servers, ${todo.length} to draft`);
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
    const dir = join("packs", "mcp", id);
    if (!existsSync(join(dir, "pack.yaml"))) {
      mkdirSync(dir, { recursive: true });
      writeFileSync(join(dir, "pack.yaml"), d.yaml);
      writeFileSync(join(dir, "tests.yaml"), d.testsYaml);
    }
    state.done[s.name] = { id, ok: true };
  } catch (e) {
    const message = (e as Error).message.slice(0, 300);
    state.done[s.name] = { id, ok: false, reason: failureReason(message), message };
  }
  save();
  console.error(
    `[bulk] ${Object.keys(state.done).length}/${servers.length} ${id} ${state.done[s.name]?.ok ? "ok" : state.done[s.name]?.reason}`,
  );
});

if (!values["dry-run"]) {
  const entries = Object.entries(state.done);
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
