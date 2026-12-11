// SPDX-License-Identifier: MIT
// SPDX-FileCopyrightText: 2026 The agent-permission-packs Authors

// Write (or, with check, compare) every generated README.
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { loadTargets } from "../../../src/core/targets.js";
import { coverage, loadCatalog, loadSeed } from "./catalog.js";
import { loadSiteConfig } from "./config.js";
import { renderPackReadme } from "./pack-readme.js";
import { renderRootReadme } from "./root-readme.js";
import { buildPackView } from "./view.js";

export interface ReadmeReport {
  written: string[];
  stale: string[];
}

const sync = (path: string, content: string, check: boolean, r: ReadmeReport) => {
  const current = existsSync(path) ? readFileSync(path, "utf8") : undefined;
  if (current === content) return;
  if (check) r.stale.push(path);
  else {
    writeFileSync(path, content);
    r.written.push(path);
  }
};

export const buildRootReadme = (root: string, check = false): ReadmeReport => {
  const report: ReadmeReport = { written: [], stale: [] };
  const cfg = loadSiteConfig(root);
  const seed = loadSeed(join(root, cfg.seed_file));
  const entries = loadCatalog(root, seed);
  const targets = loadTargets(join(root, "targets.yaml"));
  const path = join(root, "README.md");
  const next = renderRootReadme(
    readFileSync(path, "utf8"),
    entries,
    targets,
    cfg,
    coverage(entries, seed),
  );
  sync(path, next, check, report);
  return report;
};

/** Write packs/mcp/<id>/README.md for every pack, next to pack.yaml (out/ holds compiler outputs only). */
export const buildPackReadmes = (root: string, check = false): ReadmeReport => {
  const report: ReadmeReport = { written: [], stale: [] };
  const cfg = loadSiteConfig(root);
  const seed = loadSeed(join(root, cfg.seed_file));
  const targets = loadTargets(join(root, "targets.yaml"));
  for (const e of loadCatalog(root, seed)) {
    const md = renderPackReadme(buildPackView(e, targets), cfg);
    sync(join(root, e.dir, "README.md"), md, check, report);
  }
  return report;
};
