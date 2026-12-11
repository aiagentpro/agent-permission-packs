// SPDX-License-Identifier: MIT
// SPDX-FileCopyrightText: 2026 The agent-permission-packs Authors

// The launch finding: how many of the top MCP servers ship destructive or access-granting tools.
// Usage: npx tsx tools/analysis/finding.ts   (reads seed/ and packs/, writes tools/analysis/out/)
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { parse as parseYaml } from "yaml";
import { type Pack, type RiskClass, actionsOf } from "../../src/core/model.js";
import { listPackDirs, loadPackDir } from "../../src/core/packs.js";
import type { DraftState, SeedServer } from "../scripts/seed/bulk.js";
import {
  type Review,
  type ServerStats,
  agreement,
  barChart,
  onePerPack,
  sample,
  statsFor,
  summarise,
} from "./lib.js";

const cfg = parseYaml(readFileSync("config/finding.yaml", "utf8")) as {
  sample_size: number;
  sample_seed: number;
  out_dir: string;
  safe_defaults_checked: number;
  safe_defaults: Record<string, { how: string; source: string }>;
};
const seedCfg = parseYaml(readFileSync("config/seed.yaml", "utf8")) as {
  bulk_draft: { state_file: string; report_file: string };
};
const servers = parseYaml(readFileSync("tools/seed/servers.yaml", "utf8")) as {
  generated: string;
  servers: SeedServer[];
};
const state = (
  existsSync(seedCfg.bulk_draft.state_file)
    ? JSON.parse(readFileSync(seedCfg.bulk_draft.state_file, "utf8"))
    : { done: {} }
) as DraftState;

const packs = new Map<string, Pack>();
for (const dir of listPackDirs(".")) {
  const p = loadPackDir(dir).pack;
  if (p) packs.set(p.id, p);
}
const stats: ServerStats[] = [];
let failed = 0;
for (const s of servers.servers) {
  const d = state.done[s.name];
  if (!d) continue;
  if (!d.ok) {
    failed++;
    continue;
  }
  const p = packs.get(d.id);
  const installs = (s as SeedServer & { signals?: { installs?: number } }).signals?.installs ?? 0;
  if (p) stats.push(statsFor(p, s.rank, installs));
}
// Several seed entries can resolve to one pack; count each pack once.
const perPack = onePerPack(stats);
stats.length = 0;
stats.push(...perPack);
const safeDefaults = cfg.safe_defaults ?? {};
const finding = summarise(stats, failed, { safeDefaults: new Set(Object.keys(safeDefaults)) });
mkdirSync(cfg.out_dir, { recursive: true });

// Hand-check sample: written once; reviewers fill the "human" column, then rerun for the agreement rate.
const samplePath = join(cfg.out_dir, "hand-check.csv");
if (!existsSync(samplePath)) {
  const rows = ["id,tool,auto,human"];
  // Only automatic drafts: checked and verified packs no longer show the drafter's classes.
  const drafts = stats.filter((s) => s.draft);
  for (const s of sample(drafts, cfg.sample_size, cfg.sample_seed)) {
    for (const [tool, a] of Object.entries(actionsOf(packs.get(s.id) as Pack)))
      rows.push(`${s.id},${tool},${a.class},`);
  }
  writeFileSync(samplePath, `${rows.join("\n")}\n`);
}
const reviewed: Review[] = readFileSync(samplePath, "utf8")
  .split("\n")
  .slice(1)
  .map((l) => l.split(","))
  .filter((c) => c.length === 4 && c[3])
  .map(([id, tool, auto, human]) => ({
    id: id as string,
    tool: tool as string,
    auto: auto as RiskClass,
    human: human as RiskClass,
  }));
const check = reviewed.length ? agreement(reviewed) : undefined;

// Drafts against behaviour tests on the real servers (tools/analysis/draft-accuracy.ts writes the file).
const testedPath = join(cfg.out_dir, "draft-vs-tested.csv");
const tested: Review[] = existsSync(testedPath)
  ? readFileSync(testedPath, "utf8")
      .split("\n")
      .slice(1)
      .map((l) => l.split(","))
      .filter((c) => c.length === 4)
      .map(([id, tool, auto, human]) => ({
        id: id as string,
        tool: tool as string,
        auto: auto as RiskClass,
        human: human as RiskClass,
      }))
  : [];
const testedCheck = tested.length
  ? {
      ...agreement(tested),
      servers: new Set(tested.map((r) => r.id)).size,
      missedDestructive: tested.filter((r) => r.human === "destructive" && r.auto !== "destructive")
        .length,
    }
  : undefined;

const out = {
  generated_from: { seed: servers.generated, servers_in_seed: servers.servers.length },
  definitions: {
    dangerous: "at least one tool classed destructive or privilege",
    no_safe_default: `dangerous, and the server has no built-in read-only mode or opt-in flag. Checked by hand in the docs of the ${cfg.safe_defaults_checked} highest-ranked dangerous servers (config/finding.yaml lists what was found, with sources); assumed absent for the rest, so the share is an upper bound`,
    classes:
      "for automatic drafts, from the server's MCP annotations (MCP spec defaults), then name heuristics that only raise a class; tools without annotations default to write. Checked and verified packs use their reviewed classes",
    servers:
      "one per pack: seed entries that resolve to the same pack (a package and its hosted URL) count once",
    annotatedToolShare:
      "share of tools in automatic drafts whose class came from the server's own annotations (checked and verified packs no longer record this)",
    readOnlyHintShare: "share of tools in automatic drafts that the server annotates readOnlyHint",
    hand_check: "a random sample of automatic drafts only",
    caveat:
      "Drafts are automatic. draft_vs_behaviour_tests measures them against classes confirmed on the real servers (tooLoose: the draft was milder than the truth); the hand-check sample measures them against a person.",
  },
  ...finding,
  safe_defaults: safeDefaults,
  hand_check:
    check ?? "not done yet: fill the human column in tools/analysis/out/hand-check.csv and rerun",
  draft_vs_behaviour_tests:
    testedCheck ??
    "not measured: run tools/analysis/draft-accuracy.ts (it drafts each behaviour-verified server again)",
};
writeFileSync(join(cfg.out_dir, "finding.json"), `${JSON.stringify(out, null, 2)}\n`);
writeFileSync(
  join(cfg.out_dir, "servers.csv"),
  `rank,id,tools,read,write,destructive,privilege,egress,annotated\n${stats
    .sort((a, b) => a.rank - b.rank)
    .map((s) =>
      [
        s.rank,
        s.id,
        s.tools,
        s.classes.read,
        s.classes.write,
        s.classes.destructive,
        s.classes.privilege,
        s.classes.egress,
        s.annotated,
      ].join(","),
    )
    .join("\n")}\n`,
);
writeFileSync(
  join(cfg.out_dir, "headline.svg"),
  barChart(`Top ${finding.servers} MCP servers`, [
    ["Ship destructive or privilege tools", finding.dangerousShare],
    ["... with no safe default", finding.noSafeDefaultShare],
    ["Ship privilege tools", finding.privilegeShare],
    ["Draft tools classed by the server's annotations", finding.annotatedToolShare],
  ]),
);
console.log(JSON.stringify(out, null, 2));
