// SPDX-License-Identifier: MIT
// SPDX-FileCopyrightText: 2026 The agent-permission-packs Authors

// Open one tracking issue per drafted pack, in rate-limited batches. Dry run unless --apply.
// Usage: tsx tools/scripts/tracking-issues.ts [--apply --repo owner/name]
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { parseArgs } from "node:util";
import { parse as parseYaml } from "yaml";
import type { DraftState, SeedServer } from "./seed/bulk.js";
import { trackingIssue } from "./seed/issues.js";

interface Cfg {
  tracking_issues: {
    mention_top: number;
    per_batch: number;
    pause_seconds_between_batches: number;
  };
  bulk_draft: { state_file: string };
}
const cfg = parseYaml(readFileSync("config/seed.yaml", "utf8")) as Cfg;
const { values } = parseArgs({
  options: { apply: { type: "boolean", default: false }, repo: { type: "string" } },
});
const repo = values.repo ?? "aiagentpro/agent-permission-packs";
if (!/^[A-Za-z0-9-]+\/[A-Za-z0-9._-]+$/.test(repo)) throw new Error("--repo must be owner/name");
const servers = (
  parseYaml(readFileSync("tools/seed/servers.yaml", "utf8")) as { servers: SeedServer[] }
).servers;
const state = JSON.parse(readFileSync(cfg.bulk_draft.state_file, "utf8")) as DraftState;

const issues = servers
  .filter((s) => state.done[s.name]?.ok)
  .map((s) =>
    trackingIssue({
      id: state.done[s.name]?.id as string,
      rank: s.rank,
      name: s.title ?? s.name,
      repo: s.repo,
      repoSlug: repo,
      mentionTop: cfg.tracking_issues.mention_top,
    }),
  );
console.error(
  `[issues] ${issues.length} drafts, ${issues.filter((i) => i.mentions.length).length} with a maintainer mention`,
);
if (!values.apply) {
  for (const i of issues.slice(0, 3)) console.log(`--- ${i.title}\n${i.body}\n`);
  console.error("[issues] dry run; pass --apply --repo owner/name to open them");
  process.exit(0);
}
const gh = (...args: string[]) => execFileSync("gh", args, { encoding: "utf8" });
const existing = new Set(
  JSON.parse(
    gh(
      "issue",
      "list",
      "--repo",
      repo,
      "--state",
      "all",
      "--label",
      "draft",
      "--limit",
      "2000",
      "--json",
      "title",
    ),
  ).map((x: { title: string }) => x.title),
);
const todo = issues.filter((i) => !existing.has(i.title));
for (let b = 0; b < todo.length; b += cfg.tracking_issues.per_batch) {
  for (const i of todo.slice(b, b + cfg.tracking_issues.per_batch)) {
    gh(
      "issue",
      "create",
      "--repo",
      repo,
      "--title",
      i.title,
      "--body",
      i.body,
      ...i.labels.flatMap((l) => ["--label", l]),
    );
  }
  console.error(
    `[issues] opened ${Math.min(b + cfg.tracking_issues.per_batch, todo.length)}/${todo.length}`,
  );
  if (b + cfg.tracking_issues.per_batch < todo.length)
    execFileSync("sleep", [String(cfg.tracking_issues.pause_seconds_between_batches)]);
}
