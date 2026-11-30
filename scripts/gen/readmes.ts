// SPDX-License-Identifier: MIT
// SPDX-FileCopyrightText: 2026 The awesome-agent-permissions Authors

// Write (or, with check, compare) every generated README.
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { loadTargets } from "../../core/targets.js";
import { coverage, loadCatalog, loadSeed } from "./catalog.js";
import { loadSiteConfig } from "./config.js";
import { renderRootReadme } from "./root-readme.js";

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
