// SPDX-License-Identifier: MIT
// SPDX-FileCopyrightText: 2026 The agent-permission-packs Authors

// How often the automatic drafter is right, measured on the real servers: each behaviour-verified
// pack's server is drafted again, automatically, at the version its behaviour test ran against,
// and the draft's classes are compared with the classes the tests confirmed. Needs Docker and
// network (it starts each server). Writes tools/analysis/out/draft-vs-tested.csv, which
// tools/analysis/finding.ts reads.
// Usage: npx tsx tools/analysis/draft-accuracy.ts
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { parse as parseYaml } from "yaml";
import { draftServer } from "../../src/core/draft/run.js";
import { type RiskClass, actionsOf } from "../../src/core/model.js";
import { listPackDirs, loadPackDir } from "../../src/core/packs.js";
import { type Review, draftVsTested } from "./lib.js";

const cfg = parseYaml(readFileSync("config/finding.yaml", "utf8")) as { out_dir: string };

const rows: Review[] = [];
const skipped: string[] = [];
for (const dir of listPackDirs(".")) {
  const pack = loadPackDir(dir).pack;
  if (!pack || pack.status !== "verified" || !pack.verified_by_tests) continue;
  const tested = parseYaml(readFileSync(join(dir, "behaviour.yaml"), "utf8")) as { server: string };
  const version = tested.server.slice(tested.server.lastIndexOf("@") + 1);
  const distribution = pack.server.distributions[0];
  if (!distribution) continue;
  try {
    const draft = await draftServer({
      distribution,
      version: distribution.type === "remote" ? undefined : version,
      id: pack.id,
    });
    const auto = Object.fromEntries(
      Object.entries(actionsOf(draft.pack)).map(([n, a]) => [n, a.class as RiskClass]),
    );
    rows.push(...draftVsTested(pack.id, auto, pack));
    console.log(`${pack.id}: drafted ${Object.keys(auto).length} tools`);
  } catch (e) {
    skipped.push(`${pack.id} (${(e as Error).message.slice(0, 80)})`);
  }
}
mkdirSync(cfg.out_dir, { recursive: true });
writeFileSync(
  join(cfg.out_dir, "draft-vs-tested.csv"),
  `id,tool,auto,tested\n${rows.map((r) => [r.id, r.tool, r.auto, r.human].join(",")).join("\n")}\n`,
);
console.log(
  `${rows.length} tools from ${new Set(rows.map((r) => r.id)).size} packs; could not draft: ${skipped.join("; ") || "none"}`,
);
